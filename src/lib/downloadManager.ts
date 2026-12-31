"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { isAndroidNative } from "./androidBridge";
import {
  hasGlobalSearchPrivilege,
  hasPersistedGlobalAccess,
  invalidateYouTubeStreamCache,
  isYouTubeDirectAvailable,
  resolveDirectPortalAudio,
  resolveSoundCloudStreamDirect,
  resolveYouTubeStreamDirect,
  searchJioSaavnDirect,
  searchMonochromeDirect,
  searchSoundCloudDirect,
  searchYouTubeDirect,
  verifyGlobalSearchAccessFromServer,
} from "./youtubeDirect";
import { getServerConnectivityStatus } from "./mobileBackend";
import { getCachedUserSync } from "./mobileSync";
import {
  extractTrackVersionTag,
  hasMismatchedVersionQualifier,
  isMatchingExternalFallback,
} from "./externalFallbackMatcher";
import {
  getVerifiedPlayableStream,
  invalidateVerifiedPlayableStream,
  isNativeDownloadableStreamUrl,
} from "./verifiedStreamCache";
import { triggerHapticFeedback } from "./hapticFeedback";
import { parseLrc } from "./lrc";
import {
  cancelTrackAudioDownloadNative,
  clearExportedTrackMemory,
  deleteAllNativeOfflineFiles,
  deleteNativeOfflineFiles,
  downloadTrackAudioDirectNative,
  embedTagsIntoLocalAudioNative,
  exportTrackToDeviceStorage,
  getExportFileName,
  listDeviceSoundifyAudioFiles,
  saveLocalDeviceCover,
  unmarkTrackAsExported,
  type DeviceSoundifyAudioFile,
} from "./mediaExport";
import {
  APP_VERSION,
  MIN_SERVER_SUPPORTED_VERSION,
  triggerAppUpdateRequired,
} from "./appVersion";
import {
  api,
  extractCanonicalExternalUrl,
  extractYouTubeIdClient,
  getApiToken,
  invalidateSpotifyStreamCache,
  isExternalTrack,
  resolveMediaUrl,
  resolveSpotifyTrackStream,
} from "./api";
import { extractCleanTitleAndArtist, isPlaceholderLyrics, normalizePersianChars } from "./lyricsCleaner";
import { cacheCoverImage } from "./coverCacheManager";
import { resolveTrackCoversBatch } from "./motionArtwork";
import {
  isCorruptedTrackTitle,
  isGenericArtistName,
  isMissingOrFallbackCover,
  needsSmartMetadataRepair,
  resolveSmartTrackMetadata,
  sanitizeTrackTitleAndArtist,
  toLatinDigits,
} from "./smartMetadataResolver";
import {
  clearAllDownloadedTracks,
  clearOfflineCache,
  estimateStorageUsage,
  getAllDownloadedTrackMeta,
  getAllDownloadedTrackSummaries,
  getDownloadedTrack,
  getStorageBudgetInfo,
  isTrackDownloaded,
  registerEvictionListener,
  removeDownloadedTrack,
  saveDownloadedTrack,
  savePersistedOfflineLyrics,
  updateDownloadedLyrics,
  updateDownloadedTrackMetadata,
  type DownloadedLyrics,
  type DownloadedTrackRecord,
  type StorageBudgetInfo,
  type StorageEstimateResult,
} from "./offlineAudioStorage";
import type { OfflineLicense, Track } from "./types";

export type TrackDownloadStatus =
  | "idle"
  | "queued"
  | "downloading"
  | "paused"
  | "completed"
  | "downloaded"
  | "failed"
  | "error";

export interface TrackDownloadState {
  trackId: string;
  status: TrackDownloadStatus;
  progress: number; // 0 - 100
  bytesDownloaded?: number;
  totalBytes?: number;
  error?: string;
}

export interface ActiveDownloadProgress {
  trackId: string;
  track?: Track;
  progress: number;
  bytesDownloaded?: number;
  totalBytes?: number;
}

interface ActiveDownloadSession {
  abortController: AbortController;
  progress: number;
  track?: Track;
  bytesDownloaded?: number;
  totalBytes?: number;
}

interface DeferredDownload {
  resolve: (val: boolean) => void;
  reject: (err: unknown) => void;
  promise: Promise<boolean>;
}

export const MAX_CONCURRENT_DOWNLOADS = 2;
const downloadLimit = () => isAndroidNative() ? 1 : MAX_CONCURRENT_DOWNLOADS;

// Global state caches
const activeDownloads = new Map<string, ActiveDownloadSession>();
const downloadQueue: Track[] = [];
const pausedTrackIds = new Set<string>();
const downloadedTrackIds = new Set<string>();
const downloadedByPageUrl = new Map<string, string>();
const downloadedByFingerprint = new Map<string, string>();
const downloadedMetaById = new Map<
  string,
  { id: string; title: string; artistName: string; pageUrl?: string; pageUrlKey?: string; fingerprints: string[] }
>();
const deviceAudioUriByTrackId = new Map<string, string>();
const deviceAudioUriByFingerprint = new Map<string, string>();
const deviceCoverUriByTrackId = new Map<string, string>();
const deviceCoverUriByFingerprint = new Map<string, string>();
const discoveredDeviceFiles: DeviceSoundifyAudioFile[] = [];
const DOWNLOADED_INDEX_LS_KEY = "soundify_downloaded_index_v2";
const errorStates = new Map<string, string>();
const pendingDeferreds = new Map<string, DeferredDownload>();
const listeners = new Set<() => void>();
const storeChangeListeners = new Set<() => void>();
const snapshotCache = new Map<string, TrackDownloadState>();
const canonicalSnapshotCache = new Map<string, TrackDownloadState>();
const EMPTY_SNAPSHOT: TrackDownloadState = Object.freeze({ trackId: "", status: "idle", progress: 0 });
let initialized = false;
let initPromise: Promise<void> | null = null;

/**
 * On Android WebView, VPNs (V2Ray, Outline, WireGuard) frequently leave `navigator.onLine === false`
 * even while native Java `HttpURLConnection` has full internet connectivity. Never hard-block
 * native Android downloads solely on `navigator.onLine`.
 */
function isOfflineDownloadBlocked(): boolean {
  if (isAndroidNative()) return false;
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

async function isDirectDownloadAllowed(hasVerifiedPlayable = false): Promise<boolean> {
  if (hasPersistedGlobalAccess() || hasVerifiedPlayable) return true;
  try {
    const cached = getCachedUserSync();
    if (cached?.user && hasGlobalSearchPrivilege(cached.user)) {
      return true;
    }
  } catch {}
  if (getServerConnectivityStatus() !== "online") {
    return hasPersistedGlobalAccess();
  }
  try {
    const result = await Promise.race<boolean>([
      verifyGlobalSearchAccessFromServer(() => api.me()),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(hasPersistedGlobalAccess()), 1800)),
    ]);
    return Boolean(result);
  } catch {
    return hasPersistedGlobalAccess();
  }
}

function isProgressiveDownloadableAudio(url?: string | null, mime?: string | null, protocol?: string | null): boolean {
  const cleanUrl = (url || "").trim().toLowerCase();
  if (!cleanUrl.startsWith("http")) return false;
  if (cleanUrl.includes(".m3u8")) return false;
  const cleanMime = (mime || "").toLowerCase();
  if (cleanMime.includes("mpegurl")) return false;
  const cleanProto = (protocol || "").toLowerCase();
  if (cleanProto.includes("hls") || cleanProto.includes("encrypted") || cleanProto.includes("drm")) return false;
  return true;
}

async function resolveProgressiveDownloadFallback(
  track: Track,
  excludeVideoId?: string | null,
): Promise<{ url: string; userAgent: string; durationSec?: number } | null> {
  if (!isYouTubeDirectAvailable()) return null;
  const { title: cleanT, artist: cleanA } = extractCleanTitleAndArtist(track.title, track.artistName);
  const query = `${cleanA || track.artistName || ""} ${cleanT || track.title || ""}`.trim();
  if (query.length < 2) return null;
  const targetTitleForMatch = track.title || cleanT;
  const targetArtistForMatch = cleanA || track.artistName || "";
  const isCrossScriptTarget = /[\u0600-\u06FF]/.test(`${targetTitleForMatch} ${targetArtistForMatch}`);
  const scoreFallbackCandidate = (cand: Track): number => {
    let score = 100;
    const chLower = `${cand.artistName || ""} ${cand.title || ""}`.toLowerCase();
    if (/-\s*topic$/i.test((cand.artistName || "").trim()) || chLower.includes("official audio")) {
      score += 40;
    } else if (chLower.includes("official") || chLower.includes("vevo")) {
      score += 20;
    }
    if (track.durationSec > 20 && cand.durationSec > 20) {
      const diff = Math.abs(track.durationSec - cand.durationSec);
      if (diff <= 4) score += 30;
      else if (diff <= 10) score += 18;
      else if (diff > 20) score -= 25;
    }
    return score;
  };

  let hlsBackup: { url: string; userAgent: string; durationSec?: number } | null = null;
  try {
    // 1. Check fast-start YouTube progressive/HLS mirrors first
    const candidates = (await searchYouTubeDirect(query, 8)) || [];
    const ordered: Track[] = [];
    const seen = new Set<string>();
    const addCandidate = (c: Track) => {
      if (!c?.id || seen.has(c.id)) return;
      seen.add(c.id);
      ordered.push(c);
    };
    for (const c of candidates) {
      if (hasMismatchedVersionQualifier(targetTitleForMatch, c.title)) continue;
      if (
        isMatchingExternalFallback(
          targetTitleForMatch,
          targetArtistForMatch,
          c.title,
          c.artistName,
          track.durationSec,
          c.durationSec,
        )
      ) {
        addCandidate(c);
      }
    }
    // Only allow cross-script (e.g. Persian/Latin transliteration) fallback when strict matcher found nothing,
    // and NEVER accept a remix/cover/mashup/live/slowed edition mismatch or large duration divergence.
    if (ordered.length === 0 && isCrossScriptTarget) {
      for (const c of candidates) {
        if (hasMismatchedVersionQualifier(targetTitleForMatch, c.title)) continue;
        if (
          track.durationSec > 20 &&
          c.durationSec > 20 &&
          Math.abs(track.durationSec - c.durationSec) > 35
        ) {
          continue;
        }
        if (c.durationSec <= 0 || (c.durationSec >= 35 && c.durationSec <= 600)) {
          addCandidate(c);
        }
      }
    }
    ordered.sort((a, b) => scoreFallbackCandidate(b) - scoreFallbackCandidate(a));
    for (const cand of ordered.slice(0, 3)) {
      const matchedYtId = extractYouTubeIdClient(cand.pageUrl || cand.audioUrl || cand.id);
      if (!matchedYtId || (excludeVideoId && matchedYtId === excludeVideoId)) continue;
      const resolved = await resolveYouTubeStreamDirect(matchedYtId, false, true).catch(() => null);
      if (resolved?.url && isProgressiveDownloadableAudio(resolved.url, resolved.mimeType)) {
        return {
          url: resolved.url,
          userAgent: resolved.userAgent || "",
          durationSec: resolved.durationSec,
        };
      }
      if (!hlsBackup && resolved?.url && isNativeDownloadableStreamUrl(resolved.url, resolved.mimeType)) {
        hlsBackup = {
          url: resolved.url,
          userAgent: resolved.userAgent || "",
          durationSec: resolved.durationSec || cand.durationSec,
        };
      }
    }

    // 2. Try SoundCloud (progressive preferred, native-downloadable HLS accepted when matched).
    const scRawCandidates = (await searchSoundCloudDirect(query, 8).catch(() => null)) || [];
    const scMatched: Track[] = [];
    for (const sc of scRawCandidates) {
      if (hasMismatchedVersionQualifier(targetTitleForMatch, sc.title)) continue;
      if (
        isMatchingExternalFallback(
          targetTitleForMatch,
          targetArtistForMatch,
          sc.title,
          sc.artistName,
          track.durationSec,
          sc.durationSec,
        )
      ) {
        scMatched.push(sc);
      }
    }
    if (scMatched.length === 0 && isCrossScriptTarget) {
      for (const sc of scRawCandidates) {
        if (hasMismatchedVersionQualifier(targetTitleForMatch, sc.title)) continue;
        if (
          track.durationSec > 20 &&
          sc.durationSec > 20 &&
          Math.abs(track.durationSec - sc.durationSec) > 35
        ) {
          continue;
        }
        if (sc.durationSec <= 0 || (sc.durationSec >= 35 && sc.durationSec <= 600)) {
          scMatched.push(sc);
        }
      }
    }
    scMatched.sort((a, b) => scoreFallbackCandidate(b) - scoreFallbackCandidate(a));
    for (const sc of scMatched.slice(0, 3)) {
      const scUrl = extractCanonicalExternalUrl(sc.pageUrl || sc.audioUrl, sc.id);
      if (!scUrl) continue;
      const directSc = await resolveSoundCloudStreamDirect(scUrl, false).catch(() => null);
      if (directSc?.url && isProgressiveDownloadableAudio(directSc.url, directSc.mimeType, directSc.protocol)) {
        return {
          url: directSc.url,
          userAgent: directSc.userAgent || "",
          durationSec: directSc.durationSec || sc.durationSec,
        };
      }
      if (!hlsBackup && directSc?.url && isNativeDownloadableStreamUrl(directSc.url, directSc.mimeType, directSc.protocol)) {
        hlsBackup = {
          url: directSc.url,
          userAgent: directSc.userAgent || "",
          durationSec: directSc.durationSec || sc.durationSec,
        };
      }
    }

    // 3. Check Monochrome Lossless direct progressive FLAC mirror as lossless backup (plus JioSaavn 320kbps AAC)
    const [jioRaw, monoRaw] = await Promise.all([
      searchJioSaavnDirect(query, 6).catch(() => null),
      searchMonochromeDirect(query, 6).catch(() => null),
    ]);
    const directPool = [...(jioRaw || []), ...(monoRaw || [])];
    const monoMatched: Track[] = [];
    for (const m of directPool) {
      if (hasMismatchedVersionQualifier(targetTitleForMatch, m.title)) continue;
      if (
        isMatchingExternalFallback(
          targetTitleForMatch,
          targetArtistForMatch,
          m.title,
          m.artistName,
          track.durationSec,
          m.durationSec,
        )
      ) {
        monoMatched.push(m);
      }
    }
    if (monoMatched.length === 0 && isCrossScriptTarget) {
      for (const m of directPool) {
        if (hasMismatchedVersionQualifier(targetTitleForMatch, m.title)) continue;
        if (
          track.durationSec > 20 &&
          m.durationSec > 20 &&
          Math.abs(track.durationSec - m.durationSec) > 25
        ) {
          continue;
        }
        if (m.durationSec <= 0 || (m.durationSec >= 35 && m.durationSec <= 600)) {
          monoMatched.push(m);
        }
      }
    }
    monoMatched.sort((a, b) => scoreFallbackCandidate(b) - scoreFallbackCandidate(a));
    for (const m of monoMatched.slice(0, 3)) {
      const mimeHint = (m.qualityLabel || "").toLowerCase().includes("flac") ? "audio/flac" : "audio/mp4";
      if (m.audioUrl && isProgressiveDownloadableAudio(m.audioUrl, mimeHint)) {
        return {
          url: m.audioUrl,
          userAgent: "",
          durationSec: m.durationSec || track.durationSec,
        };
      }
    }
  } catch {}
  return hlsBackup;
}

function normalizeCanonicalDownloadPageUrl(rawUrl?: string): string {
  if (!rawUrl || typeof rawUrl !== "string") return "";
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  const ytId = extractYouTubeIdClient(trimmed);
  if (ytId) return `youtube:${ytId.toLowerCase()}`;
  const canonical = extractCanonicalExternalUrl(trimmed);
  return canonical ? canonical.replace(/[?#].*$/, "").replace(/\/+$/, "").toLowerCase() : "";
}

function foldDownloadKeyPart(s: string): string {
  return normalizePersianChars(s)
    .replace(/\u0131/g, "i")
    .replace(/\u0130/g, "i")
    .replace(/[\u015F\u015E]/g, "s")
    .replace(/[\u011F\u011E]/g, "g")
    .replace(/[\u00FC\u00DC]/g, "u")
    .replace(/[\u00F6\u00D6]/g, "o")
    .replace(/[\u00E7\u00C7]/g, "c")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const DOWNLOAD_FINGERPRINT_CACHE_MAX = 600;
const downloadFingerprintCache = new Map<string, string[]>();

export function computeTrackDownloadFingerprints(
  track: Pick<Track, "title" | "artistName"> | null | undefined,
): string[] {
  if (!track) return [];
  const rawArtist = track.artistName || "";
  const rawTitle = track.title || "";
  const cacheKey = `${rawArtist}\0${rawTitle}`;
  const cached = downloadFingerprintCache.get(cacheKey);
  if (cached) {
    return cached;
  }
  const versionTag = extractTrackVersionTag(rawTitle);
  const versionSuffix = versionTag ? `#v:${versionTag}` : "";
  const results = new Set<string>();
  const addPair = (a: string, t: string) => {
    const normA = foldDownloadKeyPart(a);
    const normT = foldDownloadKeyPart(t);
    if (normA.length >= 2 && normT.length >= 2) {
      results.add(`${normA}::${normT}${versionSuffix}`);
    }
  };
  const primary = extractCleanTitleAndArtist(rawTitle, rawArtist);
  addPair(primary.artist || rawArtist, primary.title || rawTitle);
  const titleParsed = extractCleanTitleAndArtist(rawTitle, "");
  if (titleParsed.artist && titleParsed.title) {
    addPair(titleParsed.artist, titleParsed.title);
  }
  const out = Array.from(results);
  if (downloadFingerprintCache.size >= DOWNLOAD_FINGERPRINT_CACHE_MAX) {
    const oldest = downloadFingerprintCache.keys().next().value;
    if (oldest !== undefined) downloadFingerprintCache.delete(oldest);
  }
  downloadFingerprintCache.set(cacheKey, out);
  return out;
}

export function computeTrackDownloadFingerprint(
  track: Pick<Track, "title" | "artistName"> | null | undefined,
): string {
  return computeTrackDownloadFingerprints(track)[0] || "";
}

function persistDownloadedIndexToLocalStorage(): void {
  if (typeof window === "undefined") return;
  try {
    const entries = Array.from(downloadedMetaById.values()).map((m) => ({
      id: m.id,
      title: m.title,
      artistName: m.artistName,
      ...(m.pageUrl ? { pageUrl: m.pageUrl } : {}),
    }));
    window.localStorage?.setItem(DOWNLOADED_INDEX_LS_KEY, JSON.stringify(entries));
  } catch {}
}

function hydrateDownloadedIndexFromLocalStorage(): void {
  if (typeof window === "undefined") return;
  try {
    const raw = window.localStorage?.getItem(DOWNLOADED_INDEX_LS_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Array<{
      id?: string;
      title?: string;
      artistName?: string;
      pageUrl?: string;
    }>;
    if (!Array.isArray(parsed)) return;
    for (const item of parsed) {
      if (item && typeof item.id === "string" && item.id) {
        registerDownloadedTrackIndex({
          id: item.id,
          title: item.title || "",
          artistName: item.artistName || "",
          pageUrl: item.pageUrl,
        });
      }
    }
  } catch {}
}

function registerDownloadedTrackIndex(
  track: Pick<Track, "id" | "title" | "artistName" | "pageUrl"> | null | undefined,
): void {
  if (!track?.id) return;
  const trackId = track.id;
  downloadedTrackIds.add(trackId);
  const pageUrlKey = normalizeCanonicalDownloadPageUrl(track.pageUrl);
  const fingerprints = computeTrackDownloadFingerprints(track);
  downloadedMetaById.set(trackId, {
    id: trackId,
    title: track.title || "",
    artistName: track.artistName || "",
    pageUrl: track.pageUrl,
    pageUrlKey: pageUrlKey || undefined,
    fingerprints,
  });
  if (pageUrlKey) {
    downloadedByPageUrl.set(pageUrlKey, trackId);
  }
  for (const fp of fingerprints) {
    downloadedByFingerprint.set(fp, trackId);
  }
}

function unregisterDownloadedTrackIndex(trackId: string): void {
  if (!trackId) return;
  const knownUri = deviceAudioUriByTrackId.get(trackId);
  downloadedTrackIds.delete(trackId);
  deviceAudioUriByTrackId.delete(trackId);
  deviceCoverUriByTrackId.delete(trackId);
  snapshotCache.delete(trackId);
  canonicalSnapshotCache.delete(trackId);
  const meta = downloadedMetaById.get(trackId);
  const metaFpSet = new Set(meta?.fingerprints || []);
  for (let i = discoveredDeviceFiles.length - 1; i >= 0; i--) {
    const df = discoveredDeviceFiles[i];
    const parsed = parseDeviceFileMeta(df);
    const dfMatchesFp =
      metaFpSet.size > 0 &&
      computeTrackDownloadFingerprints({ title: parsed.title, artistName: parsed.artist }).some((fp) =>
        metaFpSet.has(fp),
      );
    if (
      df.trackId === trackId ||
      parsed.canonicalId === trackId ||
      (knownUri && df.uri === knownUri) ||
      dfMatchesFp
    ) {
      discoveredDeviceFiles.splice(i, 1);
    }
  }
  if (meta) {
    if (meta.pageUrlKey && downloadedByPageUrl.get(meta.pageUrlKey) === trackId) {
      downloadedByPageUrl.delete(meta.pageUrlKey);
    }
    for (const fp of meta.fingerprints) {
      if (downloadedByFingerprint.get(fp) === trackId) {
        downloadedByFingerprint.delete(fp);
      }
      deviceAudioUriByFingerprint.delete(fp);
      deviceCoverUriByFingerprint.delete(fp);
    }
    downloadedMetaById.delete(trackId);
  }
}

function parseDeviceFileMeta(file: DeviceSoundifyAudioFile): {
  canonicalId: string;
  title: string;
  artist: string;
} {
  const stem = (file.fileName || "")
    .replace(/\.(?:mp3|m4a|aac|ogg|opus|wav|flac)$/i, "")
    .trim();
  let parsedArtist = (file.artist || "").trim();
  let parsedTitle = (file.title || stem).trim();
  const dashIdx = stem.indexOf(" - ");
  if (dashIdx > 0 && (!parsedArtist || isGenericArtistName(parsedArtist) || isCorruptedTrackTitle(parsedTitle))) {
    parsedArtist = stem.slice(0, dashIdx).trim();
    parsedTitle = stem.slice(dashIdx + 3).trim();
  }
  const cleanTitle = parsedTitle
    .replace(/(?:-|~|\|)\s*(?:upmusic|nex1music|rozmusic|tabamusic|musics-?fa|golsarmusic|[\w.-]+\.ir)\s*$/i, "")
    .trim();
  const latinStem = toLatinDigits(stem);
  const rawTrackId = file.trackId?.trim() || "";
  const canonicalId =
    rawTrackId && !/^\d{6,}$/.test(toLatinDigits(rawTrackId))
      ? rawTrackId
      : /^\d{6,}$/.test(latinStem)
        ? `ext-soundcloud-${latinStem}`
        : `device-${foldDownloadKeyPart(stem || file.fileName).replace(/\s+/g, "-") || "track"}`;
  return {
    canonicalId,
    title: cleanTitle || parsedTitle || stem || "Audio Track",
    artist: parsedArtist || "Soundify",
  };
}

export function registerDeviceLocalAudioFile(file: DeviceSoundifyAudioFile): void {
  if (!file || !file.uri) return;
  const parsed = parseDeviceFileMeta(file);
  const canonicalId = parsed.canonicalId;
  const parsedTitle = parsed.title;
  const parsedArtist = parsed.artist;

  if (!discoveredDeviceFiles.some((d) => d.uri === file.uri)) {
    discoveredDeviceFiles.push(file);
  }

  registerDownloadedTrackIndex({
    id: canonicalId,
    title: parsedTitle,
    artistName: parsedArtist,
  });

  deviceAudioUriByTrackId.set(canonicalId, file.uri);
  if (file.coverUri) {
    deviceCoverUriByTrackId.set(canonicalId, file.coverUri);
  }

  const allFingerprints = new Set<string>(
    computeTrackDownloadFingerprints({
      title: parsedTitle,
      artistName: parsedArtist,
    }),
  );
  if (file.title || file.artist) {
    for (const fp of computeTrackDownloadFingerprints({
      title: file.title || parsedTitle,
      artistName: file.artist || parsedArtist,
    })) {
      allFingerprints.add(fp);
    }
  }
  for (const fp of allFingerprints) {
    downloadedByFingerprint.set(fp, canonicalId);
    deviceAudioUriByFingerprint.set(fp, file.uri);
    if (file.coverUri) {
      deviceCoverUriByFingerprint.set(fp, file.coverUri);
    }
  }
}

export function resolveLocalDeviceAudioUri(
  track: Pick<Track, "id" | "title" | "artistName" | "pageUrl"> | null | undefined,
): string | null {
  if (!track) return null;
  if (track.id && deviceAudioUriByTrackId.has(track.id)) {
    return deviceAudioUriByTrackId.get(track.id) || null;
  }
  const dlId = resolveDownloadedTrackId(track);
  if (dlId && deviceAudioUriByTrackId.has(dlId)) {
    return deviceAudioUriByTrackId.get(dlId) || null;
  }
  for (const fp of computeTrackDownloadFingerprints(track)) {
    const uri = deviceAudioUriByFingerprint.get(fp);
    if (uri) return uri;
  }
  return null;
}

export function resolveLocalDeviceCoverUri(
  track: Pick<Track, "id" | "title" | "artistName" | "pageUrl"> | null | undefined,
): string | null {
  if (!track) return null;
  if (track.id && deviceCoverUriByTrackId.has(track.id)) {
    return deviceCoverUriByTrackId.get(track.id) || null;
  }
  const dlId = resolveDownloadedTrackId(track);
  if (dlId && deviceCoverUriByTrackId.has(dlId)) {
    return deviceCoverUriByTrackId.get(dlId) || null;
  }
  for (const fp of computeTrackDownloadFingerprints(track)) {
    const uri = deviceCoverUriByFingerprint.get(fp);
    if (uri) return uri;
  }
  return null;
}

export function resolveDownloadedTrackId(
  track: Pick<Track, "id" | "title" | "artistName" | "pageUrl"> | null | undefined,
  options: { matchFingerprint?: boolean } = {},
): string | null {
  if (!track || downloadedTrackIds.size === 0) return null;
  if (track.id && downloadedTrackIds.has(track.id)) {
    return track.id;
  }
  const pageUrlKey = normalizeCanonicalDownloadPageUrl(track.pageUrl);
  if (pageUrlKey) {
    const matchedByUrl = downloadedByPageUrl.get(pageUrlKey);
    if (matchedByUrl && downloadedTrackIds.has(matchedByUrl)) {
      return matchedByUrl;
    }
  }
  if (options.matchFingerprint !== false && downloadedByFingerprint.size > 0) {
    for (const fingerprint of computeTrackDownloadFingerprints(track)) {
      const matchedByFp = downloadedByFingerprint.get(fingerprint);
      if (matchedByFp && downloadedTrackIds.has(matchedByFp)) {
        return matchedByFp;
      }
    }
  }
  return null;
}

export async function resolveDownloadedTrackIdAsync(
  track: Pick<Track, "id" | "title" | "artistName" | "pageUrl"> | null | undefined,
): Promise<string | null> {
  if (!track) return null;
  const syncMatch = resolveDownloadedTrackId(track);
  if (syncMatch) return syncMatch;
  if (!initialized) {
    try {
      await initializeDownloadManager();
    } catch {}
  }
  const cachedMatch = resolveDownloadedTrackId(track);
  if (cachedMatch) return cachedMatch;
  // Once initialized, downloadedTrackIds holds every stored IDB/device track; skip redundant disk reads on online plays.
  if (initialized) {
    return null;
  }
  if (track.id) {
    try {
      if (await isTrackDownloaded(track.id)) {
        registerDownloadedTrackIndex(track);
        persistDownloadedIndexToLocalStorage();
        notifyListeners();
        return track.id;
      }
    } catch {}
  }
  return null;
}

function notifyListeners() {
  for (const listener of listeners) {
    try {
      listener();
    } catch {}
  }
}

let downloadIndexVersion = 0;

function notifyStoreChangeListeners() {
  downloadIndexVersion++;
  notifyListeners();
  for (const listener of storeChangeListeners) {
    try {
      listener();
    } catch {}
  }
}

export function useDownloadIndexVersion(): number {
  return useSyncExternalStore(
    subscribeToStoreChanges,
    () => downloadIndexVersion,
    () => 0,
  );
}

export function registerLocalDeviceCoverUri(
  track: Pick<Track, "id" | "title" | "artistName">,
  coverUri: string,
  notifyStore = true,
): void {
  if (!track || !coverUri) return;
  if (track.id) {
    deviceCoverUriByTrackId.set(track.id, coverUri);
  }
  for (const fp of computeTrackDownloadFingerprints(track)) {
    deviceCoverUriByFingerprint.set(fp, coverUri);
  }
  if (notifyStore) {
    notifyStoreChangeListeners();
  }
}

/**
 * Subscribes to database/store level changes (tracks saved, removed, cleared).
 */
export function subscribeToStoreChanges(callback: () => void): () => void {
  storeChangeListeners.add(callback);
  return () => {
    storeChangeListeners.delete(callback);
  };
}

/**
 * Resets internal in-memory caches (useful for testing or cache clearing).
 */
export function resetDownloadManagerState(): void {
  for (const session of activeDownloads.values()) {
    try {
      session.abortController.abort();
    } catch {}
  }
  for (const def of pendingDeferreds.values()) {
    try {
      def.resolve(false);
    } catch {}
  }
  pendingDeferreds.clear();
  downloadQueue.length = 0;
  pausedTrackIds.clear();
  activeDownloads.clear();
  downloadedTrackIds.clear();
  downloadedByPageUrl.clear();
  downloadedByFingerprint.clear();
  downloadedMetaById.clear();
  deviceAudioUriByTrackId.clear();
  deviceAudioUriByFingerprint.clear();
  deviceCoverUriByTrackId.clear();
  deviceCoverUriByFingerprint.clear();
  discoveredDeviceFiles.length = 0;
  try {
    if (typeof window !== "undefined") {
      window.localStorage?.removeItem(DOWNLOADED_INDEX_LS_KEY);
    }
  } catch {}
  errorStates.clear();
  snapshotCache.clear();
  canonicalSnapshotCache.clear();
  initialized = false;
  initPromise = null;
  notifyStoreChangeListeners();
}

/**
 * Initializes the downloaded tracks cache from storage using lightweight cursor metadata
 * (zero multi-MB audio blob allocation) while preserving the instant localStorage mirror.
 */
export async function initializeDownloadManager(force = false): Promise<void> {
  if (initialized && !force) return;
  if (initPromise && !force) return initPromise;

  initPromise = (async () => {
    try {
      const [metas, deviceFiles] = await Promise.all([
        getAllDownloadedTrackMeta(),
        listDeviceSoundifyAudioFiles().catch(() => [] as DeviceSoundifyAudioFile[]),
      ]);
      if (metas.length === 0 && deviceFiles.length === 0 && downloadedTrackIds.size > 0) {
        const sampleId = downloadedTrackIds.values().next().value;
        const confirmedPresent = sampleId ? await isTrackDownloaded(sampleId).catch(() => true) : false;
        if (confirmedPresent) {
          initialized = true;
          notifyListeners();
          return;
        }
      }
      downloadedTrackIds.clear();
      downloadedByPageUrl.clear();
      downloadedByFingerprint.clear();
      downloadedMetaById.clear();
      deviceAudioUriByTrackId.clear();
      deviceAudioUriByFingerprint.clear();
      deviceCoverUriByTrackId.clear();
      deviceCoverUriByFingerprint.clear();
      discoveredDeviceFiles.length = 0;
      for (const meta of metas) {
        if (meta.trackId) {
          registerDownloadedTrackIndex({
            id: meta.trackId,
            title: meta.title || "",
            artistName: meta.artistName || "",
            pageUrl: meta.pageUrl,
          });
        }
      }
      for (const df of deviceFiles) {
        registerDeviceLocalAudioFile(df);
      }
      persistDownloadedIndexToLocalStorage();
      initialized = true;
      notifyStoreChangeListeners();
    } catch {
      hydrateDownloadedIndexFromLocalStorage();
      initialized = true;
    } finally {
      initPromise = null;
    }
  })();

  return initPromise;
}

// Listen for storage budget evictions to keep download state strictly synchronized
registerEvictionListener((evictedTrackIds) => {
  for (const id of evictedTrackIds) {
    unregisterDownloadedTrackIndex(id);
    activeDownloads.delete(id);
    errorStates.delete(id);
    pausedTrackIds.delete(id);
  }
  persistDownloadedIndexToLocalStorage();
  notifyStoreChangeListeners();
});

// Synchronously hydrate cached checkmark index & kick off background IDB reconciliation on client import
if (typeof window !== "undefined") {
  hydrateDownloadedIndexFromLocalStorage();
  void initializeDownloadManager();

  window.addEventListener("online", () => {
    // Automatically resume processing pending queued downloads when internet reconnects
    processDownloadQueue();
    notifyListeners();
  });

  window.addEventListener("offline", () => {
    notifyListeners();
  });
}

/**
 * Returns the current synchronous snapshot of download state for a track ID.
 * Returns a stable, cached object reference when properties are unchanged to prevent
 * infinite re-render loops in useSyncExternalStore (React Error #185).
 */
export function getTrackDownloadSnapshot(trackId: string): TrackDownloadState {
  if (!trackId) {
    return EMPTY_SNAPSHOT;
  }

  let currentStatus: TrackDownloadStatus = "idle";
  let currentProgress = 0;
  let currentBytesDownloaded: number | undefined = undefined;
  let currentTotalBytes: number | undefined = undefined;
  let currentError: string | undefined = undefined;

  const active = activeDownloads.get(trackId);
  if (active) {
    currentStatus = "downloading";
    currentProgress = active.progress;
    currentBytesDownloaded = active.bytesDownloaded;
    currentTotalBytes = active.totalBytes;
  } else if (downloadQueue.some((t) => t.id === trackId)) {
    currentStatus = "queued";
    currentProgress = 0;
  } else if (pausedTrackIds.has(trackId)) {
    currentStatus = "paused";
    currentProgress = 0;
  } else if (errorStates.has(trackId)) {
    currentStatus = "error";
    currentProgress = 0;
    currentError = errorStates.get(trackId);
  } else if (downloadedTrackIds.has(trackId)) {
    currentStatus = "downloaded";
    currentProgress = 100;
  }

  const cached = snapshotCache.get(trackId);
  if (
    cached &&
    cached.status === currentStatus &&
    cached.progress === currentProgress &&
    cached.bytesDownloaded === currentBytesDownloaded &&
    cached.totalBytes === currentTotalBytes &&
    cached.error === currentError
  ) {
    return cached;
  }

  const nextSnapshot: TrackDownloadState = {
    trackId,
    status: currentStatus,
    progress: currentProgress,
    bytesDownloaded: currentBytesDownloaded,
    totalBytes: currentTotalBytes,
    error: currentError,
  };
  snapshotCache.set(trackId, nextSnapshot);
  return nextSnapshot;
}

export function getTrackDownloadSnapshotForTrack(
  track: Track | null | undefined,
): TrackDownloadState {
  if (!track?.id) {
    return EMPTY_SNAPSHOT;
  }
  const direct = getTrackDownloadSnapshot(track.id);
  if (direct.status !== "idle") {
    return direct;
  }
  const canonicalId = resolveDownloadedTrackId(track);
  if (canonicalId && canonicalId !== track.id) {
    const cached = canonicalSnapshotCache.get(track.id);
    if (cached && cached.status === "downloaded" && cached.progress === 100) {
      return cached;
    }
    const nextSnapshot: TrackDownloadState = {
      trackId: track.id,
      status: "downloaded",
      progress: 100,
    };
    canonicalSnapshotCache.set(track.id, nextSnapshot);
    return nextSnapshot;
  }
  return direct;
}

let activeDownloadsSnapshotCache: ActiveDownloadProgress[] = [];
let activeDownloadsCacheKey = "";

export function getActiveDownloadsSnapshot(): ActiveDownloadProgress[] {
  const result: ActiveDownloadProgress[] = [];
  let key = "";
  for (const [trackId, session] of activeDownloads.entries()) {
    result.push({
      trackId,
      track: session.track,
      progress: session.progress,
      bytesDownloaded: session.bytesDownloaded,
      totalBytes: session.totalBytes,
    });
    key += `${trackId}:${session.progress}:${session.bytesDownloaded || 0};`;
  }
  if (key === activeDownloadsCacheKey) {
    return activeDownloadsSnapshotCache;
  }
  activeDownloadsCacheKey = key;
  activeDownloadsSnapshotCache = result;
  return result;
}

export function useActiveDownloads(): ActiveDownloadProgress[] {
  return useSyncExternalStore(
    subscribeToDownloads,
    getActiveDownloadsSnapshot,
    () => []
  );
}

/**
 * Subscribes to changes in download manager state.
 */
export function subscribeToDownloads(callback: () => void): () => void {
  listeners.add(callback);
  return () => {
    listeners.delete(callback);
  };
}

/**
 * Pulls next pending track from the download queue when active slots are free.
 * Suspends queue draining if the device is offline to protect queued tracks from immediate failure.
 */
export function processDownloadQueue(): void {
  if (isOfflineDownloadBlocked()) {
    return;
  }

  while (activeDownloads.size < downloadLimit() && downloadQueue.length > 0) {
    const nextTrack = downloadQueue.shift();
    if (!nextTrack) break;
    const trackId = nextTrack.id;
    if (downloadedTrackIds.has(trackId) || activeDownloads.has(trackId) || pausedTrackIds.has(trackId)) {
      continue;
    }
    const abortController = new AbortController();
    activeDownloads.set(trackId, {
      abortController,
      progress: 0,
      track: nextTrack,
      bytesDownloaded: 0,
      totalBytes: 0,
    });
    notifyListeners();
    void runDownloadPipeline(nextTrack, abortController);
  }
}

/**
 * Internal worker that executes network fetching, blob assembly, and persistence.
 */
async function runDownloadPipeline(track: Track, abortController: AbortController): Promise<boolean> {
  const trackId = track.id;
  const signal = abortController.signal;
  // Pause/cancel releases the slot immediately. A resumed job may already own this ID.
  const ownsSession = () => activeDownloads.get(trackId)?.abortController === abortController;

  try {
    if (signal.aborted) {
      activeDownloads.delete(trackId);
      const def = pendingDeferreds.get(trackId);
      if (def) {
        pendingDeferreds.delete(trackId);
        def.resolve(false);
      }
      notifyListeners();
      processDownloadQueue();
      return false;
    }

    const alreadyResolvedId = resolveDownloadedTrackId(track, { matchFingerprint: false });
    const alreadyStored = Boolean(alreadyResolvedId) || (await isTrackDownloaded(trackId));
    if (!ownsSession()) return false;
    if (alreadyStored) {
      activeDownloads.delete(trackId);
      registerDownloadedTrackIndex(track);
      const def = pendingDeferreds.get(trackId);
      if (def) {
        pendingDeferreds.delete(trackId);
        def.resolve(true);
      }
      notifyListeners();
      processDownloadQueue();
      return true;
    }

    if (signal.aborted) {
      activeDownloads.delete(trackId);
      const def = pendingDeferreds.get(trackId);
      if (def) {
        pendingDeferreds.delete(trackId);
        def.resolve(false);
      }
      notifyListeners();
      processDownloadQueue();
      return false;
    }

    let workingTrack = track;
    const isExternalDownload = isExternalTrack(workingTrack);
    const cachedVerifiedEarly = isAndroidNative() ? getVerifiedPlayableStream(track.id) : null;
    const useDirectMobileEngine = isAndroidNative() && isYouTubeDirectAvailable();
    const isBackendOnlineNow = getServerConnectivityStatus() === "online";
    if (
      !cachedVerifiedEarly &&
      !useDirectMobileEngine &&
      isBackendOnlineNow &&
      (workingTrack.source === "spotify" || workingTrack.source === "apple" || workingTrack.source === "deezer") &&
      (!extractYouTubeIdClient(workingTrack.pageUrl || workingTrack.audioUrl || workingTrack.id) ||
        !workingTrack.audioUrl ||
        workingTrack.audioUrl.includes("open.spotify.com") ||
        workingTrack.audioUrl.includes("music.apple.com") ||
        workingTrack.audioUrl.includes("ext-spotify-") ||
        workingTrack.audioUrl.includes("ext-apple-") ||
        workingTrack.audioUrl.includes("fallback-preview.mp3"))
    ) {
      try {
        workingTrack = await Promise.race([
          resolveSpotifyTrackStream(workingTrack),
          new Promise<Track>((resolve) => setTimeout(() => resolve(workingTrack), 2500)),
        ]);
      } catch {}
    }

    let rawAudioUrl = workingTrack.audioUrl || "";
    if (!rawAudioUrl && !(isAndroidNative() && isExternalDownload)) {
      throw new Error("Track has no valid audio URL");
    }

    if (rawAudioUrl.includes("/api/stream/external") && !rawAudioUrl.includes("fastStart=")) {
      const sep = rawAudioUrl.includes("?") ? "&" : "?";
      rawAudioUrl = `${rawAudioUrl}${sep}fastStart=true`;
    }

    const resolvedAudioUrl = rawAudioUrl ? resolveMediaUrl(rawAudioUrl) : "";
    const token = getApiToken();

    // Native Android direct-to-disk download path: streams audio via Java HttpURLConnection
    // without allocating 15-40MB audio chunks/Blobs/Base64 strings inside WebView RAM.
    // External tracks on Android intentionally clear audioUrl so they resolve 100% on-device.
    const canTryNativeDirect =
      isAndroidNative() &&
      (isExternalDownload ||
        resolvedAudioUrl.startsWith("http://") ||
        resolvedAudioUrl.startsWith("https://"));

    if (canTryNativeDirect) {
      let trackToSave = sanitizeTrackTitleAndArtist(workingTrack);
      if (needsSmartMetadataRepair(trackToSave)) {
        try {
          trackToSave = await Promise.race([
            resolveSmartTrackMetadata(trackToSave),
            new Promise<Track>((resolve) => setTimeout(() => resolve(trackToSave), isBackendOnlineNow ? 2500 : 1200)),
          ]);
        } catch {}
      }

      let lyricsData: DownloadedLyrics | undefined;
      let license: OfflineLicense | undefined;
      let coverBlob: Blob | undefined;
      const auxPromise = isBackendOnlineNow
        ? Promise.allSettled([
            (async () => {
              try {
                const lyricsRes = await api.getLyrics(trackId);
                if (lyricsRes && Array.isArray(lyricsRes.lines) && lyricsRes.lines.length > 0) {
                  lyricsData = {
                    lines: lyricsRes.lines,
                    source: lyricsRes.source || "lrclib",
                    lyricsOffsetMs: lyricsRes.lyricsOffsetMs || 0,
                  };
                }
              } catch {}
            })(),
            (async () => {
              if (!token) return;
              try {
                const licRes = await api.getOfflineLicense(trackId);
                if (licRes && licRes.ok && licRes.license) {
                  license = licRes.license;
                }
              } catch {}
            })(),
          ])
        : Promise.resolve([]);

      const coverHttpUrl =
        trackToSave.coverUrl && !trackToSave.coverUrl.startsWith("blob:") && !trackToSave.coverUrl.startsWith("data:")
          ? resolveMediaUrl(trackToSave.coverUrl)
          : "";

      let lastNativeError = "";
      const attemptedUrls = new Set<string>();
      let nativeRes: Awaited<ReturnType<typeof downloadTrackAudioDirectNative>> = null;

      const runNativeAttempt = async (targetUrl: string, targetUa?: string) => {
        const cleanTarget = (targetUrl || "").trim();
        if (!cleanTarget || attemptedUrls.has(cleanTarget)) return null;
        attemptedUrls.add(cleanTarget);
        try {
          return await downloadTrackAudioDirectNative({
            url: cleanTarget,
            track: trackToSave,
            coverUrl: coverHttpUrl,
            authToken: token,
            ...(targetUa ? { userAgent: targetUa } : {}),
            appVersion: APP_VERSION,
            lyricsText: "",
            onProgress: (ev) => {
              if (signal.aborted) return;
              const cur = activeDownloads.get(trackId);
              if (cur) {
                cur.progress = ev.progress;
                cur.bytesDownloaded = ev.bytesDownloaded;
                cur.totalBytes = ev.totalBytes;
                notifyListeners();
              }
            },
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err || "");
          if (msg) lastNativeError = msg;
          return null;
        }
      };

      if (signal.aborted) {
        throw new DOMException("Download cancelled", "AbortError");
      }

      // Priority 1: Verified stream already playing or pre-resolved in ExoPlayer
      const cachedVerified =
        cachedVerifiedEarly || getVerifiedPlayableStream(track.id) || getVerifiedPlayableStream(trackToSave.id);
      if (
        cachedVerified?.url &&
        isNativeDownloadableStreamUrl(cachedVerified.url, cachedVerified.mimeType, cachedVerified.protocol)
      ) {
        if (
          cachedVerified.durationSec &&
          cachedVerified.durationSec > 0 &&
          (!trackToSave.durationSec || trackToSave.durationSec === 210)
        ) {
          trackToSave = { ...trackToSave, durationSec: cachedVerified.durationSec };
        }
        nativeRes = await runNativeAttempt(cachedVerified.url, cachedVerified.userAgent || "");
        if (signal.aborted) {
          throw new DOMException("Download cancelled", "AbortError");
        }
        if (!nativeRes) {
          invalidateVerifiedPlayableStream(track.id);
          if (trackToSave.id !== track.id) {
            invalidateVerifiedPlayableStream(trackToSave.id);
          }
        }
      }

      // Priority 2: Metadata/Source mapping for unmapped Spotify/Apple/Deezer tracks (only if backend is online & Priority 1 was absent or failed)
      if (
        !nativeRes &&
        isBackendOnlineNow &&
        !useDirectMobileEngine &&
        (trackToSave.source === "spotify" || trackToSave.source === "apple" || trackToSave.source === "deezer") &&
        (!extractYouTubeIdClient(trackToSave.pageUrl || trackToSave.audioUrl || trackToSave.id) ||
          !trackToSave.audioUrl ||
          trackToSave.audioUrl.includes("open.spotify.com") ||
          trackToSave.audioUrl.includes("music.apple.com") ||
          trackToSave.audioUrl.includes("ext-spotify-") ||
          trackToSave.audioUrl.includes("ext-apple-") ||
          trackToSave.audioUrl.includes("fallback-preview.mp3"))
      ) {
        try {
          const mapped = await Promise.race([
            resolveSpotifyTrackStream(trackToSave),
            new Promise<Track>((resolve) => setTimeout(() => resolve(trackToSave), 2500)),
          ]);
          if (mapped && mapped !== trackToSave) {
            workingTrack = mapped;
            trackToSave = sanitizeTrackTitleAndArtist(mapped);
            if (mapped.audioUrl) {
              rawAudioUrl = mapped.audioUrl;
            }
          }
        } catch {}
        if (signal.aborted) {
          throw new DOMException("Download cancelled", "AbortError");
        }
      }

      const directYtId = isYouTubeDirectAvailable()
        ? extractYouTubeIdClient(trackToSave.pageUrl || rawAudioUrl || trackToSave.id)
        : null;
      const canonicalScUrl = !directYtId
        ? extractCanonicalExternalUrl(trackToSave.pageUrl || rawAudioUrl, trackToSave.id)
        : null;
      const isSoundCloudDownload = Boolean(
        canonicalScUrl && (canonicalScUrl.includes("soundcloud.com/") || canonicalScUrl.includes("soundcloud.cloud/")),
      );

      // Priority 3: On-device direct stream resolution for YouTube / SoundCloud / Direct Portals
      if (
        !nativeRes &&
        isYouTubeDirectAvailable() &&
        (directYtId || isSoundCloudDownload || trackToSave.source === "direct")
      ) {
        try {
          const allowed = await isDirectDownloadAllowed(Boolean(cachedVerified));
          if (signal.aborted) {
            throw new DOMException("Download cancelled", "AbortError");
          }
          if (allowed) {
            if (directYtId) {
              // Step 3a: try progressive non-HLS stream without evicting working playback cache
              const progYt = await resolveYouTubeStreamDirect(directYtId, false, true).catch(() => null);
              if (signal.aborted) throw new DOMException("Download cancelled", "AbortError");
              if (
                progYt?.url &&
                isProgressiveDownloadableAudio(progYt.url, progYt.mimeType) &&
                isNativeDownloadableStreamUrl(progYt.url, progYt.mimeType)
              ) {
                if (progYt.durationSec > 0 && (!trackToSave.durationSec || trackToSave.durationSec === 210)) {
                  trackToSave = { ...trackToSave, durationSec: progYt.durationSec };
                }
                nativeRes = await runNativeAttempt(progYt.url, progYt.userAgent || "");
              }

              // Step 3b: try cached/IOS HLS downloadable stream before invalidating cache
              if (!nativeRes) {
                const anyYt =
                  progYt?.url && isNativeDownloadableStreamUrl(progYt.url, progYt.mimeType)
                    ? progYt
                    : await resolveYouTubeStreamDirect(directYtId, false, false).catch(() => null);
                if (signal.aborted) throw new DOMException("Download cancelled", "AbortError");
                if (anyYt?.url && isNativeDownloadableStreamUrl(anyYt.url, anyYt.mimeType)) {
                  if (anyYt.durationSec > 0 && (!trackToSave.durationSec || trackToSave.durationSec === 210)) {
                    trackToSave = { ...trackToSave, durationSec: anyYt.durationSec };
                  }
                  nativeRes = await runNativeAttempt(anyYt.url, anyYt.userAgent || "");
                }
              }

              // Step 3c: invalidate stale cache and force-refresh progressive/HLS once if still failing
              if (!nativeRes && directYtId) {
                invalidateVerifiedPlayableStream(trackId);
                await invalidateYouTubeStreamCache({ videoId: directYtId }).catch(() => {});
                const refreshedProg = await resolveYouTubeStreamDirect(directYtId, true, true).catch(() => null);
                if (signal.aborted) throw new DOMException("Download cancelled", "AbortError");
                const refreshedDirect =
                  refreshedProg?.url && isNativeDownloadableStreamUrl(refreshedProg.url, refreshedProg.mimeType)
                    ? refreshedProg
                    : await resolveYouTubeStreamDirect(directYtId, true, false).catch(() => null);
                if (signal.aborted) throw new DOMException("Download cancelled", "AbortError");
                if (
                  refreshedDirect?.url &&
                  isNativeDownloadableStreamUrl(refreshedDirect.url, refreshedDirect.mimeType)
                ) {
                  if (
                    refreshedDirect.durationSec > 0 &&
                    (!trackToSave.durationSec || trackToSave.durationSec === 210)
                  ) {
                    trackToSave = { ...trackToSave, durationSec: refreshedDirect.durationSec };
                  }
                  nativeRes = await runNativeAttempt(refreshedDirect.url, refreshedDirect.userAgent || "");
                }
              }
            } else if (isSoundCloudDownload && canonicalScUrl) {
              const directSc = await resolveSoundCloudStreamDirect(canonicalScUrl, false).catch(() => null);
              if (signal.aborted) throw new DOMException("Download cancelled", "AbortError");
              if (directSc?.url && isNativeDownloadableStreamUrl(directSc.url, directSc.mimeType, directSc.protocol)) {
                if (directSc.durationSec > 0 && (!trackToSave.durationSec || trackToSave.durationSec === 210)) {
                  trackToSave = { ...trackToSave, durationSec: directSc.durationSec };
                }
                nativeRes = await runNativeAttempt(directSc.url, directSc.userAgent || "");
              }
              if (!nativeRes) {
                await invalidateYouTubeStreamCache({ soundcloudUrl: canonicalScUrl }).catch(() => {});
                const refreshedSc = await resolveSoundCloudStreamDirect(canonicalScUrl, true).catch(() => null);
                if (signal.aborted) throw new DOMException("Download cancelled", "AbortError");
                if (
                  refreshedSc?.url &&
                  isNativeDownloadableStreamUrl(refreshedSc.url, refreshedSc.mimeType, refreshedSc.protocol)
                ) {
                  nativeRes = await runNativeAttempt(refreshedSc.url, refreshedSc.userAgent || "");
                }
              }
            } else if (trackToSave.source === "direct") {
              const directAudioCandidate =
                rawAudioUrl && /^https?:\/\/.*\.(?:mp3|m4a|aac|ogg|opus)(?:[?#].*)?$/i.test(rawAudioUrl)
                  ? rawAudioUrl
                  : "";
              if (directAudioCandidate) {
                nativeRes = await runNativeAttempt(directAudioCandidate);
              }
              if (!nativeRes) {
                const portalPageUrl =
                  extractCanonicalExternalUrl(trackToSave.pageUrl || rawAudioUrl, trackToSave.id) ||
                  (trackToSave.pageUrl && /^https?:\/\//i.test(trackToSave.pageUrl) ? trackToSave.pageUrl : "");
                if (portalPageUrl) {
                  const resolvedPortal = await resolveDirectPortalAudio(portalPageUrl).catch(() => null);
                  if (signal.aborted) throw new DOMException("Download cancelled", "AbortError");
                  if (resolvedPortal && isNativeDownloadableStreamUrl(resolvedPortal)) {
                    nativeRes = await runNativeAttempt(resolvedPortal);
                  }
                }
              }
            }
          }
        } catch (abortErr) {
          if (signal.aborted) throw abortErr;
        }
      }

      if (signal.aborted) {
        throw new DOMException("Download cancelled", "AbortError");
      }

      // Priority 4: Direct HTTP / Soundify catalog track URLs (non-/api/stream/external)
      if (
        !nativeRes &&
        resolvedAudioUrl &&
        (resolvedAudioUrl.startsWith("http://") || resolvedAudioUrl.startsWith("https://")) &&
        !resolvedAudioUrl.includes("/api/stream/external")
      ) {
        nativeRes = await runNativeAttempt(resolvedAudioUrl);
        if (signal.aborted) {
          throw new DOMException("Download cancelled", "AbortError");
        }
      }

      // Priority 5: On-device matched mirror fallback (YouTube + SoundCloud)
      if (!nativeRes && (trackToSave.source === "spotify" || trackToSave.source === "apple" || trackToSave.source === "deezer")) {
        invalidateSpotifyStreamCache(trackToSave.id);
      }

      if (!nativeRes && isExternalTrack(trackToSave) && isYouTubeDirectAvailable()) {
        const earlyMirror = await resolveProgressiveDownloadFallback(trackToSave, directYtId).catch(() => null);
        if (signal.aborted) {
          throw new DOMException("Download cancelled", "AbortError");
        }
        if (earlyMirror?.url) {
          if (earlyMirror.durationSec && (!trackToSave.durationSec || trackToSave.durationSec === 210)) {
            trackToSave = { ...trackToSave, durationSec: earlyMirror.durationSec };
          }
          nativeRes = await runNativeAttempt(earlyMirror.url, earlyMirror.userAgent);
        }
      }

      if (signal.aborted) {
        throw new DOMException("Download cancelled", "AbortError");
      }

      // Priority 6: Backend refresh + proxy stream strictly disabled on Android native direct engine
      if (
        !(isAndroidNative() || isYouTubeDirectAvailable()) &&
        !nativeRes &&
        (isExternalTrack(trackToSave) || rawAudioUrl.includes("/api/stream/external"))
      ) {
        try {
          const { title: refT, artist: refA } = extractCleanTitleAndArtist(trackToSave.title, trackToSave.artistName);
          const refreshRes = await Promise.race([
            api.refreshStreamUrl(
              trackToSave.id,
              trackToSave.pageUrl || rawAudioUrl,
              refT || trackToSave.title,
              refA || trackToSave.artistName,
            ),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000)),
          ]);
          if (signal.aborted) {
            throw new DOMException("Download cancelled", "AbortError");
          }
          if (refreshRes?.ok && (refreshRes.streamUrl || refreshRes.audioUrl)) {
            const candUrl =
              refreshRes.streamUrl && !refreshRes.streamUrl.includes("googlevideo.com")
                ? refreshRes.streamUrl
                : resolveMediaUrl(refreshRes.audioUrl || refreshRes.streamUrl || "");
            if (candUrl) {
              nativeRes = await runNativeAttempt(candUrl);
            }
          }
        } catch (abortErr) {
          if (signal.aborted) throw abortErr;
        }
        if (!nativeRes && resolvedAudioUrl.includes("/api/stream/external")) {
          nativeRes = await runNativeAttempt(resolvedAudioUrl);
        }
      }

      if (signal.aborted) {
        throw new DOMException("Download cancelled", "AbortError");
      }

      if (nativeRes && nativeRes.success) {
        await Promise.race([
          auxPromise,
          new Promise((resolve) => setTimeout(resolve, 1500)),
        ]);
        const localUri = nativeRes.privateUri || nativeRes.uri || "";
        if (nativeRes.coverPath) {
          try {
            const covRes = await fetch(nativeRes.coverPath);
            if (covRes.ok) {
              const b = await covRes.blob();
              if (b.size > 0 && b.size <= 1_500_000) coverBlob = b;
            }
          } catch {}
        }
        if (!ownsSession()) return false;
        const finalDuration =
          nativeRes.durationSec && nativeRes.durationSec > 0
            ? nativeRes.durationSec
            : trackToSave.durationSec || 0;
        const finalizedTrack: Track = {
          ...trackToSave,
          durationSec: finalDuration,
          audioUrl: localUri || trackToSave.audioUrl,
        };
        const embeddedLyricsText =
          lyricsData && lyricsData.lines.length > 0
            ? lyricsData.lines
                .map((line) => {
                  const text = (line?.text || "").trim();
                  if (!text) return "";
                  if (typeof line.timeMs === "number" && Number.isFinite(line.timeMs) && line.timeMs >= 0) {
                    const totalCs = Math.floor((line.timeMs + 5) / 10);
                    const cs = totalCs % 100;
                    const totalSec = Math.floor(totalCs / 100);
                    const s = totalSec % 60;
                    const m = Math.floor(totalSec / 60);
                    return `[${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(cs).padStart(2, "0")}]${text}`;
                  }
                  return text;
                })
                .filter(Boolean)
                .join("\n")
            : "";
        if (embeddedLyricsText || coverBlob) {
          void embedTagsIntoLocalAudioNative({
            trackId,
            publicUri: nativeRes.uri || "",
            privateUri: nativeRes.privateUri || "",
            fileName: getExportFileName(finalizedTrack),
            title: finalizedTrack.title || "",
            artist: finalizedTrack.artistName || "",
            album: finalizedTrack.album || "Soundify",
            coverBlob,
            lyricsText: embeddedLyricsText,
          }).catch(() => false);
        }
        if (lyricsData && lyricsData.lines.length > 0) {
          void savePersistedOfflineLyrics(
            { trackId, fingerprint: computeTrackDownloadFingerprint(finalizedTrack) },
            lyricsData,
          ).catch(() => {});
        }
        await saveDownloadedTrack(
          finalizedTrack,
          new Blob([], { type: "audio/mpeg" }),
          lyricsData,
          coverBlob,
          license,
          nativeRes.sizeBytes,
        );
        // Keep accurate byte size for storage metrics
        await updateDownloadedTrackMetadata(trackId, { durationSec: finalDuration });
        if (!ownsSession()) return false;
        if (localUri) {
          registerDeviceLocalAudioFile({
            uri: localUri,
            fileName: getExportFileName(finalizedTrack),
            title: finalizedTrack.title || "",
            artist: finalizedTrack.artistName || "",
            trackId: finalizedTrack.id,
            durationSec: finalDuration,
            sizeBytes: nativeRes.sizeBytes,
            coverUri: nativeRes.coverPath,
          });
        }
        activeDownloads.delete(trackId);
        registerDownloadedTrackIndex(finalizedTrack);
        persistDownloadedIndexToLocalStorage();
        notifyStoreChangeListeners();
        void triggerHapticFeedback("downloadComplete");
        const def = pendingDeferreds.get(trackId);
        if (def) {
          pendingDeferreds.delete(trackId);
          def.resolve(true);
        }
        processDownloadQueue();
        return true;
      }

      if (isExternalTrack(trackToSave) || rawAudioUrl.includes("/api/stream/external") || !rawAudioUrl) {
        throw new Error(lastNativeError || "دانلود مستقیم قطعه ناموفق بود؛ لطفاً دوباره تلاش کنید");
      }
    }

    const headers: Record<string, string> = {
      Accept: "audio/*, */*",
      "X-App-Version": APP_VERSION,
    };
    if (token) {
      headers["Authorization"] = `Bearer ${token}`;
    }

    let audioRes = await fetch(resolvedAudioUrl, {
      signal,
      headers,
      credentials: "same-origin",
    });

    if (!audioRes.ok) {
      if (audioRes.status === 426) {
        try {
          const errData = (await audioRes.clone().json()) as { error?: string; errorFa?: string; errorEn?: string; code?: string; message?: string; minSupportedVersion?: string };
          triggerAppUpdateRequired({
            minSupportedVersion: errData?.minSupportedVersion || MIN_SERVER_SUPPORTED_VERSION,
            message: errData?.message,
            messageFa: errData?.errorFa || errData?.message,
            messageEn: errData?.errorEn || errData?.message,
          });
        } catch {
          triggerAppUpdateRequired({
            minSupportedVersion: MIN_SERVER_SUPPORTED_VERSION,
          });
        }
      }
      // If it's an external track (YouTube / SoundCloud / Spotify) and initial fetch failed, attempt refreshing the stream token
      const isExternal =
        isExternalTrack(workingTrack) ||
        rawAudioUrl.includes("/api/stream/external");

      if (isExternal && !(isAndroidNative() || isYouTubeDirectAvailable())) {
        try {
          const refreshRes = await api.refreshStreamUrl(workingTrack.id, workingTrack.pageUrl || rawAudioUrl);
          if (refreshRes && refreshRes.ok && refreshRes.audioUrl) {
            const refreshedMediaUrl = resolveMediaUrl(refreshRes.audioUrl);
            audioRes = await fetch(refreshedMediaUrl, {
              signal,
              headers,
              credentials: "same-origin",
            });
          }
        } catch {}
      }

      if (!audioRes.ok) {
        throw new Error(`Failed to download audio (${audioRes.status} ${audioRes.statusText})`);
      }
    }

    const contentLength = audioRes.headers.get("content-length");
    const totalBytes = contentLength ? parseInt(contentLength, 10) : 0;
    let receivedBytes = 0;
    let audioBlob: Blob;

    if (audioRes.body && typeof audioRes.body.getReader === "function") {
      const reader = audioRes.body.getReader();
      const chunks: Uint8Array[] = [];
      let lastProgressPaint = -Infinity;

      while (true) {
        const { done, value } = await reader.read();
        if (!ownsSession()) return false;
        if (done) break;
        if (value) {
          chunks.push(value);
          receivedBytes += value.length;
          const effectiveTotal =
            totalBytes > 0
              ? totalBytes
              : track.durationSec
                ? track.durationSec * 16000
                : 3.5 * 1024 * 1024;
          const pct = Math.min(95, Math.max(1, Math.round((receivedBytes / effectiveTotal) * 90)));
          const currentSession = activeDownloads.get(trackId);
          if (currentSession && (currentSession.progress !== pct || currentSession.bytesDownloaded !== receivedBytes)) {
            currentSession.progress = pct;
            currentSession.bytesDownloaded = receivedBytes;
            currentSession.totalBytes = totalBytes > 0 ? totalBytes : effectiveTotal;
            // Preserve exact byte counts without rendering every network chunk.
            const now = performance.now();
            if (now - lastProgressPaint >= 100) {
              lastProgressPaint = now;
              notifyListeners();
            }
          }
        }
      }

      const currentSession = activeDownloads.get(trackId);
      if (currentSession) {
        currentSession.progress = 96;
        currentSession.bytesDownloaded = receivedBytes;
        currentSession.totalBytes = totalBytes > 0 ? totalBytes : receivedBytes;
        notifyListeners();
      }

      const contentType = audioRes.headers.get("content-type") || "audio/mpeg";
      audioBlob = new Blob(chunks as BlobPart[], { type: contentType });
      chunks.length = 0;
    } else {
      const currentSession = activeDownloads.get(trackId);
      if (currentSession) {
        currentSession.progress = 60;
        notifyListeners();
      }
      audioBlob = await audioRes.blob();
    }

    // Fast concurrent resolution of auxiliary assets (cover, lyrics, license)
    // with a strict timeout so downloads finish in seconds and never hang on external lyrics providers
    let coverBlob: Blob | undefined;
    let lyricsData: DownloadedLyrics | undefined;
    let license: OfflineLicense | undefined;

    const auxController = new AbortController();
    const auxTimer = setTimeout(() => auxController.abort(), 5500);

    const coverFetchPromise = (async () => {
      if (!track.coverUrl || track.coverUrl.startsWith("blob:")) return;
      try {
        const auxHeaders: Record<string, string> = {
          Accept: "image/*, */*",
          "X-App-Version": APP_VERSION,
        };
        if (token) {
          auxHeaders["Authorization"] = `Bearer ${token}`;
        }

        const candidateUrls: string[] = [];
        if (track.coverUrl.startsWith("http://") || track.coverUrl.startsWith("https://")) {
          const ytId =
            extractYouTubeIdClient(track.coverUrl) ||
            extractYouTubeIdClient(track.pageUrl || "") ||
            extractYouTubeIdClient(track.id);
          const externalSourceUrl = ytId
            ? `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`
            : track.coverUrl;
          candidateUrls.push(
            resolveMediaUrl(
              `/api/stream/external-cover?url=${encodeURIComponent(externalSourceUrl)}&id=${encodeURIComponent(track.id)}`,
            ),
          );
          if (track.coverUrl !== candidateUrls[0]) {
            candidateUrls.push(resolveMediaUrl(track.coverUrl));
          }
        } else {
          candidateUrls.push(resolveMediaUrl(track.coverUrl));
        }

        for (const candidateUrl of candidateUrls) {
          try {
            const isSameApi = !candidateUrl.startsWith("http") || candidateUrl.includes("/api/");
            const coverRes = await fetch(candidateUrl, {
              signal: auxController.signal,
              ...(isSameApi ? { headers: auxHeaders, credentials: "same-origin" as RequestCredentials } : {}),
            });
            if (coverRes.ok) {
              const candidateBlob = await coverRes.blob();
              if (
                candidateBlob instanceof Blob &&
                candidateBlob.size > 0 &&
                (!candidateBlob.type || candidateBlob.type.startsWith("image/") || candidateBlob.type === "application/octet-stream")
              ) {
                coverBlob = candidateBlob;
                return;
              }
            }
          } catch {}
        }
      } catch {}
    })();

    let downloadCommitted = false;
    const persistFetchedLyrics = (resolved: DownloadedLyrics) => {
      if (!resolved || !Array.isArray(resolved.lines) || resolved.lines.length === 0) return;
      if (isPlaceholderLyrics(resolved)) return;
      lyricsData = resolved;
      if (downloadCommitted) {
        void updateDownloadedLyrics(trackId, resolved).catch(() => {});
        void savePersistedOfflineLyrics(
          { trackId, fingerprint: computeTrackDownloadFingerprint(track) },
          resolved,
        ).catch(() => {});
      }
    };

    const lyricsFetchPromise = (async () => {
      try {
        const lyricsRes = await api.getLyrics(trackId);
        if (
          lyricsRes &&
          Array.isArray(lyricsRes.lines) &&
          lyricsRes.lines.length > 0 &&
          !isPlaceholderLyrics(lyricsRes)
        ) {
          persistFetchedLyrics({
            lines: lyricsRes.lines,
            source: lyricsRes.source || "lrclib",
            lyricsOffsetMs: lyricsRes.lyricsOffsetMs || 0,
          });
          return;
        }
      } catch {}

      // Fast fallback to embedded or quick auto-fetch
      const inlineLyrics = (track as unknown as { lyrics?: string }).lyrics;
      if (typeof inlineLyrics === "string" && inlineLyrics.trim()) {
        const parsed = parseLrc(inlineLyrics);
        if (parsed.length > 0 && !isPlaceholderLyrics({ lines: parsed, source: "embedded" })) {
          persistFetchedLyrics({
            lines: parsed,
            source: "embedded",
            lyricsOffsetMs: 0,
          });
          return;
        }
      }

      try {
        const { title: cleanTitle, artist: cleanArtist } = extractCleanTitleAndArtist(
          track.title || "",
          track.artistName || "",
        );
        const autoRes = await api.autoFetchLyrics(trackId, {
          queryTitle: cleanTitle || track.title,
          queryArtist: cleanArtist || track.artistName,
          durationSec: track.durationSec,
        });
        if (
          autoRes &&
          autoRes.found &&
          Array.isArray(autoRes.lines) &&
          autoRes.lines.length > 0 &&
          !isPlaceholderLyrics(autoRes)
        ) {
          persistFetchedLyrics({
            lines: autoRes.lines,
            source: autoRes.source || "lrclib",
            lyricsOffsetMs: 0,
          });
        } else if (autoRes?.lrcContent) {
          const parsed = parseLrc(autoRes.lrcContent);
          if (parsed.length > 0 && !isPlaceholderLyrics({ lines: parsed, source: autoRes.source })) {
            persistFetchedLyrics({
              lines: parsed,
              source: autoRes.source || "lrclib",
              lyricsOffsetMs: 0,
            });
          }
        }
      } catch {}
    })();

    const licenseFetchPromise = (async () => {
      if (!token) return;
      try {
        const licRes = await api.getOfflineLicense(trackId);
        if (licRes && licRes.ok && licRes.license) {
          license = licRes.license;
        }
      } catch {}
    })();

    let deadline: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise((resolve) => { deadline = setTimeout(resolve, 9000); });
    await Promise.race([
      Promise.allSettled([coverFetchPromise, lyricsFetchPromise, licenseFetchPromise]),
      timeoutPromise,
    ]);
    clearTimeout(deadline);
    clearTimeout(auxTimer);
    if (!ownsSession()) return false;

    const savingSession = activeDownloads.get(trackId);
    if (savingSession) {
      savingSession.progress = 98;
      notifyListeners();
    }

    if (coverBlob instanceof Blob && coverBlob.size > 0 && track.coverUrl && !track.coverUrl.startsWith("blob:")) {
      void cacheCoverImage(resolveMediaUrl(track.coverUrl), coverBlob).catch(() => {});
    }
    if (
      lyricsData &&
      Array.isArray(lyricsData.lines) &&
      lyricsData.lines.length > 0 &&
      !isPlaceholderLyrics(lyricsData)
    ) {
      void savePersistedOfflineLyrics(
        { trackId, fingerprint: computeTrackDownloadFingerprint(track) },
        lyricsData,
      ).catch(() => {});
    } else {
      lyricsData = undefined;
    }

    let trackToSave = sanitizeTrackTitleAndArtist(track);
    if (needsSmartMetadataRepair(trackToSave)) {
      try {
        trackToSave = await Promise.race([
          resolveSmartTrackMetadata(trackToSave),
          new Promise<Track>((resolve) => setTimeout(() => resolve(trackToSave), 3500)),
        ]);
      } catch {}
    }
    if (!coverBlob && trackToSave.coverUrl && trackToSave.coverUrl !== track.coverUrl && trackToSave.coverUrl.startsWith("http")) {
      try {
        const fetchedCover = await fetch(trackToSave.coverUrl);
        if (fetchedCover.ok) {
          const b = await fetchedCover.blob();
          if (b.size > 0 && (!b.type || b.type.startsWith("image/"))) {
            coverBlob = b;
          }
        }
      } catch {}
    }

    // Save record to IndexedDB (commits on tx.oncomplete)
    if (!ownsSession()) return false;
    await saveDownloadedTrack(trackToSave, audioBlob, lyricsData, coverBlob, license);
    if (!ownsSession()) return false;
    downloadCommitted = true;
    activeDownloads.delete(trackId);
    registerDownloadedTrackIndex(trackToSave);
    persistDownloadedIndexToLocalStorage();
    notifyStoreChangeListeners();
    void triggerHapticFeedback("downloadComplete");

    // Export to device public Music/Soundify + permanent private offline dir immediately (with cover + lyrics ID3 tags)
    try {
      const plainLyricsText = lyricsData?.lines
        ? lyricsData.lines
            .map((l) => (l?.text || "").trim())
            .filter(Boolean)
            .join("\n")
        : "";
      const expRes = await exportTrackToDeviceStorage(trackToSave, audioBlob, coverBlob, plainLyricsText);
      const localUri = expRes.privateUri || expRes.uri;
      if (expRes.success && localUri) {
        registerDeviceLocalAudioFile({
          uri: localUri,
          fileName: `${trackToSave.artistName || "Soundify"} - ${trackToSave.title || trackToSave.id}.mp3`,
          title: trackToSave.title || "",
          artist: trackToSave.artistName || "",
          trackId: trackToSave.id,
          durationSec: trackToSave.durationSec,
          sizeBytes: audioBlob.size,
        });
      }
    } catch (autoExpErr) {
      console.warn("Auto-export to device storage non-fatal error:", autoExpErr);
    }

    const def = pendingDeferreds.get(trackId);
    if (def) {
      pendingDeferreds.delete(trackId);
      def.resolve(true);
    }

    processDownloadQueue();
    return true;
  } catch (err: unknown) {
    if (!ownsSession()) return false;
    activeDownloads.delete(trackId);

    if (signal.aborted) {
      const def = pendingDeferreds.get(trackId);
      if (def) {
        pendingDeferreds.delete(trackId);
        def.resolve(false);
      }
      notifyListeners();
      processDownloadQueue();
      return false;
    }

    const isOfflineNow = isOfflineDownloadBlocked();
    const errorMsg = isOfflineNow
      ? "اتصال اینترنت برای دانلود قطعه برقرار نیست"
      : err instanceof Error ? err.message : "Download failed";
    errorStates.set(trackId, errorMsg);
    notifyListeners();

    const def = pendingDeferreds.get(trackId);
    if (def) {
      pendingDeferreds.delete(trackId);
      def.resolve(false);
    }

    if (!isOfflineNow) {
      processDownloadQueue();
    }
    return false;
  }
}

/**
 * Initiates or queues the download of audio, cover, and lyrics for a given track.
 */
export function startTrackDownload(track: Track): Promise<boolean> {
  if (!track || !track.id) return Promise.resolve(false);
  const trackId = track.id;

  // Already downloaded (exact ID or canonical pageUrl/artist+title match)?
  if (resolveDownloadedTrackId(track)) {
    return Promise.resolve(true);
  }

  // Already downloading?
  const existingActive = activeDownloads.get(trackId);
  if (existingActive) {
    const existingDef = pendingDeferreds.get(trackId);
    return existingDef ? existingDef.promise : Promise.resolve(true);
  }

  // Already in download queue?
  if (downloadQueue.some((t) => t.id === trackId)) {
    const existingDef = pendingDeferreds.get(trackId);
    return existingDef ? existingDef.promise : Promise.resolve(true);
  }

  if (typeof window !== "undefined" && isOfflineDownloadBlocked()) {
    errorStates.set(trackId, "اتصال اینترنت برای دانلود قطعه برقرار نیست");
    notifyListeners();
    return Promise.resolve(false);
  }

  errorStates.delete(trackId);
  pausedTrackIds.delete(trackId);

  let resolveDeferred!: (val: boolean) => void;
  let rejectDeferred!: (err: unknown) => void;
  const promise = new Promise<boolean>((resolve, reject) => {
    resolveDeferred = resolve;
    rejectDeferred = reject;
  });
  pendingDeferreds.set(trackId, { resolve: resolveDeferred, reject: rejectDeferred, promise });

  if (activeDownloads.size >= downloadLimit()) {
    downloadQueue.push(track);
    notifyListeners();
    return promise;
  }

  const abortController = new AbortController();
  activeDownloads.set(trackId, {
    abortController,
    progress: 0,
    track,
    bytesDownloaded: 0,
    totalBytes: 0,
  });
  notifyListeners();

  void runDownloadPipeline(track, abortController);
  return promise;
}

/**
 * Pauses an ongoing or queued download for a track.
 */
export function pauseTrackDownload(trackId: string): void {
  const session = activeDownloads.get(trackId);
  if (session) {
    try {
      session.abortController.abort();
    } catch {}
    activeDownloads.delete(trackId);
  }
  void cancelTrackAudioDownloadNative(trackId);

  const qIdx = downloadQueue.findIndex((t) => t.id === trackId);
  if (qIdx >= 0) {
    downloadQueue.splice(qIdx, 1);
  }

  pausedTrackIds.add(trackId);
  errorStates.delete(trackId);

  const def = pendingDeferreds.get(trackId);
  if (def) {
    pendingDeferreds.delete(trackId);
    def.resolve(false);
  }

  notifyListeners();
  processDownloadQueue();
}

/**
 * Resumes a paused track download.
 */
export function resumeTrackDownload(track: Track): Promise<boolean> {
  if (!track || !track.id) return Promise.resolve(false);
  pausedTrackIds.delete(track.id);
  errorStates.delete(track.id);
  notifyListeners();
  return startTrackDownload(track);
}

/**
 * Retries a failed track download.
 */
export function retryTrackDownload(track: Track): Promise<boolean> {
  if (!track || !track.id) return Promise.resolve(false);
  errorStates.delete(track.id);
  pausedTrackIds.delete(track.id);
  notifyListeners();
  return startTrackDownload(track);
}

/**
 * Enqueues a batch of tracks to download.
 */
export function batchDownloadTracks(tracks: Track[]): Promise<boolean[]> {
  return Promise.all(tracks.map((t) => startTrackDownload(t)));
}

/**
 * Cancels an ongoing or queued download session for a track.
 */
export function cancelTrackDownload(trackId: string): void {
  const session = activeDownloads.get(trackId);
  if (session) {
    try {
      session.abortController.abort();
    } catch {}
    activeDownloads.delete(trackId);
  }
  void cancelTrackAudioDownloadNative(trackId);

  const qIdx = downloadQueue.findIndex((t) => t.id === trackId);
  if (qIdx >= 0) {
    downloadQueue.splice(qIdx, 1);
  }

  pausedTrackIds.delete(trackId);
  errorStates.delete(trackId);

  const def = pendingDeferreds.get(trackId);
  if (def) {
    pendingDeferreds.delete(trackId);
    def.resolve(false);
  }

  notifyListeners();
  processDownloadQueue();
}

interface NativeDeletePayload {
  trackId: string;
  extraTrackIds: string[];
  audioUri?: string;
  fileName?: string;
  title?: string;
  artist?: string;
}

async function resolveNativeDeleteMetadata(
  seedIds: string[],
  trackHint?: Pick<Track, "id" | "title" | "artistName" | "pageUrl"> | null,
): Promise<{ allIds: string[]; nativeTargets: NativeDeletePayload[] }> {
  const allIdSet = new Set<string>();
  const collectedMeta: Array<{
    id: string;
    audioUri?: string;
    fileName?: string;
    title?: string;
    artist?: string;
  }> = [];

  for (const rawId of seedIds) {
    const id = (rawId || "").trim();
    if (!id) continue;
    allIdSet.add(id);
    const resolvedCanonical = resolveDownloadedTrackId(
      trackHint && trackHint.id === id
        ? trackHint
        : {
            id,
            title: downloadedMetaById.get(id)?.title || "",
            artistName: downloadedMetaById.get(id)?.artistName || "",
            pageUrl: downloadedMetaById.get(id)?.pageUrl,
          },
    );
    if (resolvedCanonical) {
      allIdSet.add(resolvedCanonical);
    }
  }

  if (trackHint?.id) {
    allIdSet.add(trackHint.id);
    const resolvedHint = resolveDownloadedTrackId(trackHint);
    if (resolvedHint) allIdSet.add(resolvedHint);
  }

  // Also expand aliases across fingerprints/pageUrls in downloadedMetaById and discoveredDeviceFiles
  const seedFingerprints = new Set<string>();
  if (trackHint) {
    for (const fp of computeTrackDownloadFingerprints(trackHint)) seedFingerprints.add(fp);
  }
  for (const id of Array.from(allIdSet)) {
    const m = downloadedMetaById.get(id);
    if (m) {
      for (const fp of m.fingerprints) seedFingerprints.add(fp);
    }
  }
  if (seedFingerprints.size > 0) {
    for (const [candidateId, meta] of downloadedMetaById.entries()) {
      if (meta.fingerprints.some((fp) => seedFingerprints.has(fp))) {
        allIdSet.add(candidateId);
      }
    }
    for (const df of discoveredDeviceFiles) {
      const parsed = parseDeviceFileMeta(df);
      const fps = computeTrackDownloadFingerprints({ title: parsed.title, artistName: parsed.artist });
      if (fps.some((fp) => seedFingerprints.has(fp))) {
        if (df.trackId) allIdSet.add(df.trackId);
        allIdSet.add(parsed.canonicalId);
      }
    }
  }

  const allIds = Array.from(allIdSet);
  for (const id of allIds) {
    const meta = downloadedMetaById.get(id);
    const deviceFile = discoveredDeviceFiles.find((d) => {
      const parsed = parseDeviceFileMeta(d);
      return d.trackId === id || parsed.canonicalId === id || d.uri === deviceAudioUriByTrackId.get(id);
    });
    let audioUri =
      deviceAudioUriByTrackId.get(id) ||
      deviceFile?.uri ||
      resolveLocalDeviceAudioUri({
        id,
        title: meta?.title || trackHint?.title || "",
        artistName: meta?.artistName || trackHint?.artistName || "",
        pageUrl: meta?.pageUrl || trackHint?.pageUrl,
      }) ||
      undefined;
    let fileName = deviceFile?.fileName || undefined;
    let title = meta?.title || (trackHint?.id === id ? trackHint.title : "") || deviceFile?.title || undefined;
    let artist = meta?.artistName || (trackHint?.id === id ? trackHint.artistName : "") || deviceFile?.artist || undefined;

    if (!title || !artist) {
      try {
        const storedRec = await getDownloadedTrack(id);
        if (storedRec?.track) {
          title = title || storedRec.track.title || storedRec.track.titleFa;
          artist = artist || storedRec.track.artistName || storedRec.track.artistNameFa;
        }
      } catch {}
    }

    if (!audioUri && deviceFile?.uri) audioUri = deviceFile.uri;
    if (!fileName && audioUri && audioUri.startsWith("file://")) {
      const seg = decodeURIComponent(audioUri.split("/").pop() || "");
      if (seg) fileName = seg;
    }

    collectedMeta.push({ id, audioUri, fileName, title, artist });
  }

  const nativeTargets: NativeDeletePayload[] = [];
  const metaById = new Map(collectedMeta.map((c) => [c.id, c]));
  const targetsToEmit = seedIds.length > 0 ? seedIds : allIds.slice(0, 1);
  for (const seedId of targetsToEmit) {
    const cleanSeed = (seedId || "").trim();
    if (!cleanSeed) continue;
    const item = metaById.get(cleanSeed) || collectedMeta[0];
    if (!item) continue;
    nativeTargets.push({
      trackId: cleanSeed,
      extraTrackIds: allIds.filter((x) => x !== cleanSeed),
      audioUri: item.audioUri || collectedMeta.find((c) => c.audioUri)?.audioUri,
      fileName: item.fileName || collectedMeta.find((c) => c.fileName)?.fileName,
      title: item.title || collectedMeta.find((c) => c.title)?.title,
      artist: item.artist || collectedMeta.find((c) => c.artist)?.artist,
    });
  }

  return { allIds, nativeTargets };
}

/**
 * Removes a downloaded track from offline storage, device Music/Soundify storage, and cache.
 */
export async function removeTrackDownload(
  trackId: string,
  trackHint?: Pick<Track, "id" | "title" | "artistName" | "pageUrl"> | null,
): Promise<boolean> {
  const { allIds, nativeTargets } = await resolveNativeDeleteMetadata([trackId], trackHint);
  for (const id of allIds) {
    cancelTrackDownload(id);
    errorStates.delete(id);
    pausedTrackIds.delete(id);
  }

  let success = false;
  for (const id of allIds) {
    if (await removeDownloadedTrack(id)) {
      success = true;
    }
  }
  for (const payload of nativeTargets) {
    await deleteNativeOfflineFiles(payload);
  }
  for (const id of allIds) {
    unmarkTrackAsExported(id);
    unregisterDownloadedTrackIndex(id);
  }
  canonicalSnapshotCache.clear();
  persistDownloadedIndexToLocalStorage();
  notifyStoreChangeListeners();
  return success;
}

/**
 * Atomically deletes a list of track IDs from offline storage, device storage, and cache.
 */
export async function batchDeleteTracks(trackIds: string[]): Promise<boolean> {
  if (!Array.isArray(trackIds) || trackIds.length === 0) return true;

  const { allIds, nativeTargets } = await resolveNativeDeleteMetadata(trackIds);
  for (const id of allIds) {
    cancelTrackDownload(id);
    errorStates.delete(id);
    pausedTrackIds.delete(id);
  }

  let allSuccess = true;
  for (const id of allIds) {
    const ok = await removeDownloadedTrack(id);
    if (!ok) allSuccess = false;
  }

  // Delete native app-private + public Music/Soundify files per track BEFORE notifying store listeners
  for (const payload of nativeTargets) {
    await deleteNativeOfflineFiles(payload);
  }

  for (const id of allIds) {
    unmarkTrackAsExported(id);
    unregisterDownloadedTrackIndex(id);
  }

  canonicalSnapshotCache.clear();
  persistDownloadedIndexToLocalStorage();
  notifyStoreChangeListeners();
  return allSuccess;
}

/**
 * Clears all downloaded tracks (including native app-private & Music/Soundify files) and resets state.
 */
export async function clearAllDownloads(): Promise<void> {
  for (const session of activeDownloads.values()) {
    try {
      session.abortController.abort();
    } catch {}
  }
  for (const def of pendingDeferreds.values()) {
    try {
      def.resolve(false);
    } catch {}
  }
  pendingDeferreds.clear();
  downloadQueue.length = 0;
  pausedTrackIds.clear();
  activeDownloads.clear();
  downloadedTrackIds.clear();
  downloadedByPageUrl.clear();
  downloadedByFingerprint.clear();
  downloadedMetaById.clear();
  deviceAudioUriByTrackId.clear();
  deviceAudioUriByFingerprint.clear();
  deviceCoverUriByTrackId.clear();
  deviceCoverUriByFingerprint.clear();
  discoveredDeviceFiles.length = 0;
  snapshotCache.clear();
  canonicalSnapshotCache.clear();
  clearExportedTrackMemory();
  try {
    if (typeof window !== "undefined") {
      window.localStorage?.removeItem(DOWNLOADED_INDEX_LS_KEY);
    }
  } catch {}
  errorStates.clear();
  await clearAllDownloadedTracks();
  await deleteAllNativeOfflineFiles();
  notifyStoreChangeListeners();
}

/**
 * Hook to monitor and control download state for a specific track.
 */
export function useTrackDownload(track: Track | null | undefined) {
  const trackId = track?.id || "";

  // Subscribe to changes in download manager
  const state = useSyncExternalStore(
    subscribeToDownloads,
    () => getTrackDownloadSnapshotForTrack(track),
    () => getTrackDownloadSnapshotForTrack(track),
  );

  const isDownloaded = state.status === "downloaded" || state.status === "completed";
  const isDownloading = state.status === "downloading";
  const isQueued = state.status === "queued";
  const isPaused = state.status === "paused";
  const isFailed = state.status === "error" || state.status === "failed";

  const download = async (): Promise<boolean> => {
    if (!track) return false;
    return startTrackDownload(track);
  };

  const pause = (): void => {
    if (!trackId) return;
    pauseTrackDownload(trackId);
  };

  const resume = async (): Promise<boolean> => {
    if (!track) return false;
    return resumeTrackDownload(track);
  };

  const retry = async (): Promise<boolean> => {
    if (!track) return false;
    return retryTrackDownload(track);
  };

  const remove = async (): Promise<boolean> => {
    if (!trackId) return false;
    return removeTrackDownload(trackId, track);
  };

  const cancel = (): void => {
    if (!trackId) return;
    cancelTrackDownload(trackId);
  };

  return {
    status: state.status,
    progress: state.progress,
    error: state.error,
    isDownloaded,
    isDownloading,
    isQueued,
    isPaused,
    isFailed,
    download,
    pause,
    resume,
    retry,
    remove,
    cancel,
  };
}

const attemptedBackgroundRepairs = new Set<string>();

function extractDeviceCoverSearchParts(track: Track): { queryTitle: string; queryArtist: string; query: string } {
  const cleaned = extractCleanTitleAndArtist(track.title || "", track.artistName || "");
  let queryTitle = (cleaned.title || track.title || "").trim();
  let queryArtist = isGenericArtistName(cleaned.artist || track.artistName) ? "" : (cleaned.artist || track.artistName || "").trim();
  // Filenames often follow "ActualArtist - ActualTitle" under a SoundCloud reposter artist tag
  if (queryTitle.includes(" - ")) {
    const split = extractCleanTitleAndArtist(queryTitle, "");
    if (split.title && split.artist && !isGenericArtistName(split.artist)) {
      queryTitle = split.title.trim();
      queryArtist = split.artist.trim();
    }
  }
  const query = `${queryArtist ? `${queryArtist} ` : ""}${queryTitle}`.trim();
  return { queryTitle, queryArtist, query };
}

function titleSharesCoreWords(expectedTitle: string, candidateTitle: string): boolean {
  const normTokens = (s: string) =>
    foldDownloadKeyPart(s)
      .split(/\s+/)
      .filter((w) => w.length >= 2);
  const exp = normTokens(expectedTitle);
  const candSet = new Set(normTokens(candidateTitle));
  if (exp.length === 0 || candSet.size === 0) return false;
  let hits = 0;
  for (const tok of exp) {
    if (candSet.has(tok)) hits++;
  }
  return hits >= Math.max(1, Math.ceil(exp.length * 0.5));
}

async function recoverMissingCoverOnline(track: Track): Promise<string | null> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return null;
  if (!isYouTubeDirectAvailable()) return null;
  const { queryTitle, query } = extractDeviceCoverSearchParts(track);
  if (query.length < 2 || isCorruptedTrackTitle(queryTitle)) return null;

  try {
    const scList = (await searchSoundCloudDirect(query, 4).catch(() => null)) || [];
    for (const sc of scList) {
      if (sc?.coverUrl && sc.coverUrl.startsWith("http") && titleSharesCoreWords(queryTitle, sc.title)) {
        return sc.coverUrl;
      }
    }
    const ytList = (await searchYouTubeDirect(query, 4).catch(() => null)) || [];
    for (const yt of ytList) {
      if (yt?.coverUrl && yt.coverUrl.startsWith("http") && titleSharesCoreWords(queryTitle, yt.title)) {
        return yt.coverUrl;
      }
    }
  } catch {}
  return null;
}

/**
 * Hook to access all downloaded tracks and storage metrics for the Library tab and Settings.
 */
export function useDownloadedTracks() {
  const [tracks, setTracks] = useState<DownloadedTrackRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [storageEstimate, setStorageEstimate] = useState<StorageEstimateResult>({
    usageBytes: 0,
    quotaBytes: 1024 * 1024 * 1024,
    trackCount: 0,
    songsBytes: 0,
    cacheBytes: 0,
  });
  const [storageBudgetInfo, setStorageBudgetInfo] = useState<StorageBudgetInfo>({
    usageBytes: 0,
    maxStorageBytes: 250 * 1024 * 1024,
    trackCount: 0,
    maxTracks: 50,
    usagePercent: 0,
    songsBytes: 0,
    cacheBytes: 0,
  });

  const refresh = async (isInitial = false) => {
    if (isInitial) setLoading(true);
    try {
      const [all, liveDeviceFiles] = await Promise.all([
        getAllDownloadedTrackSummaries(),
        listDeviceSoundifyAudioFiles().catch(() => [] as DeviceSoundifyAudioFile[]),
      ]);

      discoveredDeviceFiles.length = 0;
      for (const df of liveDeviceFiles) {
        registerDeviceLocalAudioFile(df);
      }

      const idbIds = new Set<string>();
      const idbFingerprints = new Set<string>();
      for (const rec of all) {
        if (rec?.trackId) idbIds.add(rec.trackId);
        if (rec?.track) {
          for (const fp of computeTrackDownloadFingerprints(rec.track)) {
            idbFingerprints.add(fp);
          }
        }
      }

      const deviceOnlyRecords: DownloadedTrackRecord[] = [];
      const seenDeviceIds = new Set<string>();
      const allDeviceFiles = [...discoveredDeviceFiles];
      const fallbackBaseMs = Date.now();
      for (let idx = 0; idx < allDeviceFiles.length; idx++) {
        const df = allDeviceFiles[idx];
        if (!df?.uri) continue;
        const meta = parseDeviceFileMeta(df);
        const fps = computeTrackDownloadFingerprints({
          title: meta.title,
          artistName: meta.artist,
        });
        const matchedInIdb =
          idbIds.has(meta.canonicalId) ||
          fps.some((fp) => idbFingerprints.has(fp));
        if (matchedInIdb || seenDeviceIds.has(meta.canonicalId)) {
          continue;
        }
        seenDeviceIds.add(meta.canonicalId);
        const syntheticTrack: Track = {
          id: meta.canonicalId,
          title: meta.title,
          titleFa: meta.title,
          artistId: "offline",
          artistName: meta.artist,
          artistNameFa: meta.artist,
          artistAvatarColor: "#6366f1",
          album: "Soundify Offline",
          albumFa: "آفلاین ساندیفای",
          genre: "Offline",
          mood: "Offline",
          coverUrl:
            resolveLocalDeviceCoverUri({
              id: meta.canonicalId,
              title: meta.title,
              artistName: meta.artist,
            }) ||
            df.coverUri ||
            "",
          audioUrl: df.uri,
          durationSec: df.durationSec || 0,
          waveform: [],
          playsCount: 0,
          likesCount: 0,
          repostsCount: 0,
          likedByMe: false,
          repostedByMe: false,
          source: (df.source as Track["source"]) || "local",
          hasLyrics: false,
          lyricsSource: "none",
          createdAt: new Date().toISOString(),
          accentColor: "#6366f1",
        };
        const downloadedAt =
          typeof df.modifiedAtMs === "number" && df.modifiedAtMs > 0
            ? df.modifiedAtMs
            : Math.max(1, fallbackBaseMs - idx);
        deviceOnlyRecords.push({
          trackId: meta.canonicalId,
          track: syntheticTrack,
          audioBlob: new Blob([], { type: "audio/mpeg" }),
          downloadedAt,
          sizeBytes: df.sizeBytes || 0,
        });
      }

      const combined = [...all, ...deviceOnlyRecords].sort(
        (a, b) => (b.downloadedAt || 0) - (a.downloadedAt || 0),
      );
      // Avoid eager JNI/Base64 cover decoding across hundreds of tracks at once:
      // OptimizedTrackImage resolves IndexedDB blob & native device covers lazily ONLY for visible rows.
      const enriched = combined.map((rec) => {
        const rawCover = rec.track.coverUrl || "";
        if (rawCover && !rawCover.startsWith("blob:") && !rawCover.startsWith("data:")) {
          const resolved = resolveMediaUrl(rawCover);
          if (resolved !== rawCover) {
            return {
              ...rec,
              track: {
                ...rec.track,
                coverUrl: resolved,
              },
            };
          }
        }
        if (rawCover.startsWith("data:") || rawCover.startsWith("blob:")) {
          return {
            ...rec,
            track: {
              ...rec.track,
              coverUrl: "",
            },
          };
        }
        return rec;
      });
      setTracks(enriched);

      // Keep canonical download index in sync (ID, pageUrl, device Music/Soundify files, and artist+title fingerprints)
      downloadedTrackIds.clear();
      downloadedByPageUrl.clear();
      downloadedByFingerprint.clear();
      downloadedMetaById.clear();
      for (const rec of all) {
        if (rec.trackId) {
          registerDownloadedTrackIndex(rec.track);
        }
      }
      for (const df of discoveredDeviceFiles) {
        registerDeviceLocalAudioFile(df);
      }
      persistDownloadedIndexToLocalStorage();

      const [estimate, budget] = await Promise.all([
        estimateStorageUsage(),
        getStorageBudgetInfo(),
      ]);
      setStorageEstimate(estimate);
      setStorageBudgetInfo(budget);

      // Non-blocking background auto-repair for downloaded tracks (IDB + reinstalled Music/Soundify files)
      const brokenRecs = enriched
        .filter(
          (rec) =>
            !attemptedBackgroundRepairs.has(rec.trackId) &&
            (needsSmartMetadataRepair(rec.track) || isMissingOrFallbackCover(rec.track.coverUrl)),
        )
        .slice(0, 48);
      if (brokenRecs.length > 0) {
        for (const rec of brokenRecs) {
          attemptedBackgroundRepairs.add(rec.trackId);
        }
        void (async () => {
          const isOnline = typeof navigator === "undefined" || navigator.onLine !== false;
          const patchedById = new Map<string, Track>();
          const batchCovers: Record<string, string> = {};

          if (isOnline) {
            const missingCoverItems = brokenRecs
              .filter((rec) => isMissingOrFallbackCover(rec.track.coverUrl))
              .map((rec) => {
                const { queryTitle, queryArtist } = extractDeviceCoverSearchParts(rec.track);
                return { id: rec.trackId, title: queryTitle, artistName: queryArtist };
              })
              .filter((item) => item.title && !isCorruptedTrackTitle(item.title));

            for (let i = 0; i < missingCoverItems.length; i += 24) {
              try {
                const chunkRes = await resolveTrackCoversBatch(missingCoverItems.slice(i, i + 24));
                Object.assign(batchCovers, chunkRes);
              } catch {}
            }
          }

          const flushUiPatches = () => {
            if (patchedById.size === 0) return;
            persistDownloadedIndexToLocalStorage();
            const snapshot = new Map(patchedById);
            setTracks((prev) =>
              prev.map((item) => {
                const updated = snapshot.get(item.trackId);
                return updated ? { ...item, track: { ...item.track, ...updated } } : item;
              }),
            );
          };

          let repairedSinceFlush = 0;
          for (const rec of brokenRecs) {
            try {
              let workingTrack = rec.track;
              const batchCoverUrl = batchCovers[rec.trackId];
              if (batchCoverUrl && isMissingOrFallbackCover(workingTrack.coverUrl)) {
                workingTrack = { ...workingTrack, coverUrl: batchCoverUrl };
              }

              let repaired = needsSmartMetadataRepair(workingTrack)
                ? await resolveSmartTrackMetadata(workingTrack)
                : workingTrack;

              if (isMissingOrFallbackCover(repaired.coverUrl)) {
                const directCoverUrl = await recoverMissingCoverOnline(repaired);
                if (directCoverUrl) {
                  repaired = { ...repaired, coverUrl: directCoverUrl };
                }
              }

              const changed =
                repaired.title !== rec.track.title ||
                repaired.artistName !== rec.track.artistName ||
                repaired.coverUrl !== rec.track.coverUrl;

              if (changed) {
                patchedById.set(rec.trackId, repaired);
                registerDownloadedTrackIndex(repaired);
                if (repaired.coverUrl && !isMissingOrFallbackCover(repaired.coverUrl)) {
                  registerLocalDeviceCoverUri(repaired, repaired.coverUrl, false);
                }

                let newCoverBlob: Blob | undefined;
                if (!rec.coverBlob && repaired.coverUrl && repaired.coverUrl.startsWith("http")) {
                  try {
                    const covRes = await fetch(repaired.coverUrl);
                    if (covRes.ok) {
                      const b = await covRes.blob();
                      if (b.size > 0 && (!b.type || b.type.startsWith("image/"))) {
                        newCoverBlob = b;
                      }
                    }
                  } catch {}
                }

                if (newCoverBlob) {
                  void cacheCoverImage(repaired.coverUrl, newCoverBlob).catch(() => {});
                  await saveLocalDeviceCover(rec.trackId, newCoverBlob).catch(() => null);
                }

                await updateDownloadedTrackMetadata(
                  rec.trackId,
                  {
                    title: repaired.title,
                    titleFa: repaired.titleFa || repaired.title,
                    artistName: repaired.artistName,
                    artistNameFa: repaired.artistNameFa || repaired.artistName,
                    coverUrl: repaired.coverUrl,
                    pageUrl: repaired.pageUrl,
                  },
                  newCoverBlob,
                );

                repairedSinceFlush++;
                if (repairedSinceFlush >= 3) {
                  repairedSinceFlush = 0;
                  flushUiPatches();
                }
              }
            } catch {}
          }
          flushUiPatches();
        })();
      }
    } catch {
      // ignore
    } finally {
      if (isInitial) setLoading(false);
    }
  };

  useEffect(() => {
    let mounted = true;
    queueMicrotask(() => {
      if (mounted) void refresh(true);
    });

    const unsubscribe = subscribeToStoreChanges(() => {
      if (mounted) void refresh(false);
    });
    return () => {
      mounted = false;
      unsubscribe();
    };
  }, []);

  const removeTrack = async (trackId: string): Promise<boolean> => {
    const ok = await removeTrackDownload(trackId);
    if (ok) {
      await refresh();
    }
    return ok;
  };

  const batchDelete = async (trackIds: string[]): Promise<boolean> => {
    const ok = await batchDeleteTracks(trackIds);
    await refresh();
    return ok;
  };

  const clearCache = (): void => {
    clearOfflineCache();
    notifyStoreChangeListeners();
  };

  const clearAll = async (): Promise<void> => {
    await clearAllDownloads();
    await refresh();
  };

  const totalSizeBytes = tracks.reduce((acc, t) => acc + (t.sizeBytes || 0), 0);

  return {
    downloadedTracks: tracks,
    loading,
    totalSizeBytes,
    storageEstimate,
    storageBudgetInfo,
    refresh,
    removeTrack,
    batchDeleteTracks: batchDelete,
    clearCache,
    clearAll,
  };
}
