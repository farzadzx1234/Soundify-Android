/**
 * Media Export Service for Soundify Android
 *
 * Saves/exports audio tracks directly to the phone's public storage
 * (Android MediaStore / Music folder or Download folder via browser download trigger)
 * so that native Android music players (Samsung Music, Mi Music, VLC, Google Files, etc.)
 * can discover, index, and play them offline.
 */

import { isAndroidNative } from "./androidBridge";
import { getDownloadedTrack } from "./offlineAudioStorage";
import { resolveMediaUrl } from "./api";
import { triggerHapticFeedback } from "./hapticFeedback";
import type { Track } from "./types";

export interface ExportResult {
  success: boolean;
  alreadyExists?: boolean;
  path?: string;
  uri?: string;
  privateUri?: string;
  method: "native-mediastore" | "web-download";
  error?: string;
}

export interface DeviceSoundifyAudioFile {
  uri: string;
  fileName: string;
  title: string;
  artist: string;
  trackId?: string;
  durationSec?: number;
  sizeBytes?: number;
  modifiedAtMs?: number;
  coverUri?: string;
  source?: string;
}

function getMediaStorePluginNative(): {
  beginAudioUpload?: () => Promise<{ uploadId: string }>;
  appendAudioChunk?: (options: { uploadId: string; base64: string }) => Promise<void>;
  finishAudioUpload?: (options: Record<string, unknown>) => Promise<{
    success: boolean;
    alreadyExists?: boolean;
    path?: string;
    uri?: string;
    privateUri?: string;
  }>;
  saveAudioToDevice?: (options: Record<string, unknown>) => Promise<{
    success: boolean;
    alreadyExists?: boolean;
    path?: string;
    uri?: string;
    privateUri?: string;
  }>;
  listDeviceSoundifyAudio?: () => Promise<{ files?: DeviceSoundifyAudioFile[] }>;
  getLocalCoverDataUrl?: (options: { trackId?: string; audioUri?: string; coverUri?: string }) => Promise<{ dataUrl?: string | null }>;
  saveLocalCover?: (options: { trackId: string; coverBase64: string }) => Promise<{ success?: boolean; coverUri?: string }>;
  saveLocalLyrics?: (options: { trackId: string; lyricsJson: string }) => Promise<{ success?: boolean }>;
  getLocalLyrics?: (options: { trackId: string }) => Promise<{ lyricsJson?: string | null }>;
  embedTagsIntoAudioFile?: (options: {
    trackId?: string;
    publicUri?: string;
    privateUri?: string;
    fileName?: string;
    title?: string;
    artist?: string;
    album?: string;
    coverBase64?: string;
    lyricsText?: string;
  }) => Promise<{ success?: boolean }>;
  getEmbeddedLyricsFromAudio?: (options: {
    audioUri: string;
  }) => Promise<{ lyricsText?: string | null }>;
  deleteOfflineFiles?: (options: {
    trackId: string;
    extraTrackIds?: string[];
    audioUri?: string;
    fileName?: string;
    title?: string;
    artist?: string;
  }) => Promise<{ success?: boolean; prompted?: boolean } | void>;
  deleteAllOfflineFiles?: () => Promise<{ success?: boolean; prompted?: boolean } | void>;
  listDeviceAudioFiles?: () => Promise<{
    permissionDenied?: boolean;
    tracks?: Array<{
      id: string;
      mediaId?: number;
      title: string;
      artistName: string;
      album?: string;
      durationSec: number;
      contentUri: string;
      albumArtUri?: string;
      sizeBytes?: number;
      fileName?: string;
    }>;
  }>;
  downloadAudioDirect?: (options: {
    url: string;
    trackId: string;
    fileName: string;
    coverUrl?: string;
    authToken?: string;
    userAgent?: string;
    appVersion?: string;
    lyricsText?: string;
    title: string;
    artist: string;
    album: string;
    durationSec?: number;
  }) => Promise<{
    success: boolean;
    alreadyExists?: boolean;
    path?: string;
    uri?: string;
    privateUri?: string;
    coverPath?: string;
    sizeBytes?: number;
    durationSec?: number;
  }>;
  cancelAudioDownload?: (options: { trackId: string }) => Promise<{ ok?: boolean }>;
  saveCustomPlaylistsBackup?: (options: { playlistsJson: string }) => Promise<{ ok?: boolean }>;
  getCustomPlaylistsBackup?: () => Promise<{ ok?: boolean; playlistsJson?: string }>;
  exportLyricVideo?: (options: {
    trackId?: string;
    audioUrl?: string;
    coverUrl?: string;
    coverBase64?: string;
    authToken?: string;
    title: string;
    artist: string;
    startMs: number;
    durationMs: number;
    theme: string;
    lyrics: Array<{ timeMs: number; text: string; translation?: string }>;
    saveToGallery?: boolean;
  }) => Promise<{
    success?: boolean;
    filePath?: string;
    fileName?: string;
    contentUri?: string;
    gallerySaved?: boolean;
    hasAudio?: boolean;
  }>;
  saveImageToGallery?: (options: {
    base64DataUrl: string;
    fileName: string;
  }) => Promise<{ success?: boolean; filePath?: string; contentUri?: string }>;
  fetchImageAsDataUrl?: (options: {
    url?: string;
    authToken?: string;
    trackId?: string;
  }) => Promise<{ dataUrl?: string }>;
  shareMediaFile?: (options: {
    filePath: string;
    mimeType: string;
    title: string;
  }) => Promise<{ ok?: boolean }>;
  uploadLocalRelayTrack?: (options: {
    uri: string;
    coverUri?: string;
    coverBase64?: string;
    uploadUrl: string;
    authToken: string;
    deviceId: string;
    title?: string;
    artistName?: string;
    album?: string;
    durationSec?: number;
  }) => Promise<{
    ok?: boolean;
    relayId?: string;
    expiresAt?: number;
    track?: Track;
  }>;
  addListener?: (
    eventName: string,
    listenerFunc: (data: {
      trackId?: string;
      progress?: number;
      stage?: string;
      bytesDownloaded?: number;
      totalBytes?: number;
    }) => void,
  ) => Promise<{ remove: () => Promise<void> }> | { remove: () => void };
} | null {
  if (!isAndroidNative()) return null;
  const win =
    typeof window !== "undefined"
      ? window
      : (globalThis as unknown as { window?: Window & typeof globalThis }).window;
  const plugins = win?.Capacitor?.Plugins as Record<string, unknown> | undefined;
  return (plugins?.MediaStorePlugin as ReturnType<typeof getMediaStorePluginNative>) || null;
}

const localCoverDataUrlCache = new Map<string, string>();
const localCoverInFlight = new Map<string, Promise<string | null>>();
const MAX_LOCAL_COVER_DATA_URLS = 400;

function setLocalCoverCacheEntry(key: string, dataUrl: string): void {
  if (!key || !dataUrl) return;
  if (localCoverDataUrlCache.has(key)) {
    localCoverDataUrlCache.delete(key);
  } else if (localCoverDataUrlCache.size >= MAX_LOCAL_COVER_DATA_URLS) {
    const oldest = localCoverDataUrlCache.keys().next().value;
    if (oldest) localCoverDataUrlCache.delete(oldest);
  }
  localCoverDataUrlCache.set(key, dataUrl);
}

function getLocalCoverCacheEntry(key?: string): string | null {
  if (!key) return null;
  const hit = localCoverDataUrlCache.get(key);
  if (!hit) return null;
  // Refresh LRU recency on hit so actively playing tracks are never evicted
  localCoverDataUrlCache.delete(key);
  localCoverDataUrlCache.set(key, hit);
  return hit;
}

export function getCachedLocalDeviceCoverDataUrl(trackId?: string, audioUri?: string, coverUri?: string): string | null {
  if (trackId) {
    const byId = getLocalCoverCacheEntry(trackId);
    if (byId) return byId;
  }
  if (audioUri) {
    const byUri = getLocalCoverCacheEntry(`uri:${audioUri}`);
    if (byUri) return byUri;
  }
  if (coverUri) {
    const byCover = getLocalCoverCacheEntry(`cover:${coverUri}`);
    if (byCover) return byCover;
  }
  return null;
}

export async function cancelTrackAudioDownloadNative(trackId: string): Promise<void> {
  if (!trackId) return;
  try {
    const plugin = getMediaStorePluginNative();
    if (plugin?.cancelAudioDownload) {
      await plugin.cancelAudioDownload({ trackId });
    }
  } catch {}
}

export async function downloadTrackAudioDirectNative(options: {
  url: string;
  track: Track;
  coverUrl?: string;
  authToken?: string | null;
  userAgent?: string;
  appVersion: string;
  lyricsText?: string;
  onProgress?: (ev: { progress: number; bytesDownloaded: number; totalBytes: number }) => void;
}): Promise<{
  success: boolean;
  uri?: string;
  privateUri?: string;
  coverPath?: string;
  path?: string;
  sizeBytes: number;
  durationSec: number;
} | null> {
  const plugin = getMediaStorePluginNative();
  if (!plugin?.downloadAudioDirect) return null;

  let handle: { remove: () => Promise<void> | void } | null = null;
  if (options.onProgress && typeof plugin.addListener === "function") {
    try {
      const sub = await plugin.addListener("downloadProgress", (ev) => {
        if (!ev || ev.trackId !== options.track.id) return;
        options.onProgress?.({
          progress: typeof ev.progress === "number" ? ev.progress : 0,
          bytesDownloaded: typeof ev.bytesDownloaded === "number" ? ev.bytesDownloaded : 0,
          totalBytes: typeof ev.totalBytes === "number" ? ev.totalBytes : 0,
        });
      });
      if (sub && typeof sub.remove === "function") {
        handle = sub;
      }
    } catch {}
  }

  try {
    const fileName = getExportFileName(options.track);
    const res = await plugin.downloadAudioDirect({
      url: options.url,
      trackId: options.track.id,
      fileName,
      coverUrl: options.coverUrl || "",
      authToken: options.authToken || "",
      userAgent: options.userAgent || "",
      appVersion: options.appVersion,
      lyricsText: options.lyricsText || "",
      title: options.track.title || "",
      artist: options.track.artistName || "",
      album: options.track.album || "Soundify",
      durationSec: options.track.durationSec || 0,
    });
    if (!res || !res.success) return null;
    markTrackAsExported(options.track.id);
    return {
      success: true,
      uri: res.uri,
      privateUri: res.privateUri,
      coverPath: res.coverPath,
      path: res.path,
      sizeBytes: typeof res.sizeBytes === "number" ? res.sizeBytes : 0,
      durationSec: typeof res.durationSec === "number" ? res.durationSec : 0,
    };
  } finally {
    try {
      await handle?.remove();
    } catch {}
  }
}

export async function listDeviceSoundifyAudioFiles(): Promise<DeviceSoundifyAudioFile[]> {
  try {
    const plugin = getMediaStorePluginNative();
    if (!plugin?.listDeviceSoundifyAudio) return [];
    const res = await plugin.listDeviceSoundifyAudio();
    return Array.isArray(res?.files) ? res.files.filter((f) => Boolean(f?.uri && f?.fileName)) : [];
  } catch {
    return [];
  }
}

export async function listAllDeviceMusicTracks(): Promise<{ permissionDenied: boolean; tracks: Track[] }> {
  try {
    const plugin = getMediaStorePluginNative();
    if (!plugin?.listDeviceAudioFiles) {
      return { permissionDenied: false, tracks: [] };
    }
    const res = await plugin.listDeviceAudioFiles();
    if (res?.permissionDenied) {
      return { permissionDenied: true, tracks: [] };
    }
    const raw = Array.isArray(res?.tracks) ? res.tracks : [];
    const tracks: Track[] = raw
      .filter((item) => Boolean(item?.contentUri && item?.id))
      .map((item) => ({
        id: item.id,
        title: item.title || item.fileName || "Audio Track",
        titleFa: item.title || item.fileName || "قطعه صوتی",
        artistId: `local-${(item.artistName || "unknown").toLowerCase().replace(/\s+/g, "-")}`,
        artistName: item.artistName || "Unknown Artist",
        artistNameFa: item.artistName || "هنرمند ناشناس",
        artistAvatarColor: "#10b981",
        album: item.album || "Local Music",
        albumFa: item.album || "آهنگ‌های دستگاه",
        genre: "Local",
        mood: "Device",
        durationSec: Math.max(1, Number(item.durationSec) || 180),
        audioUrl: item.contentUri,
        coverUrl: item.albumArtUri || "/images/logo-icon.png",
        accentColor: "#10b981",
        waveform: [0.35, 0.55, 0.72, 0.48, 0.8, 0.62, 0.45, 0.7, 0.52, 0.65],
        hasLyrics: false,
        lyricsSource: "none",
        playsCount: 0,
        likesCount: 0,
        repostsCount: 0,
        likedByMe: false,
        repostedByMe: false,
        uploadedBy: "device",
        createdAt: new Date().toISOString(),
      }));
    return { permissionDenied: false, tracks };
  } catch {
    return { permissionDenied: false, tracks: [] };
  }
}

export async function getLocalDeviceCoverDataUrl(opts: {
  trackId?: string;
  audioUri?: string;
  coverUri?: string;
}): Promise<string | null> {
  if (!opts.trackId && !opts.audioUri && !opts.coverUri) return null;
  const cached = getCachedLocalDeviceCoverDataUrl(opts.trackId, opts.audioUri, opts.coverUri);
  if (cached) return cached;

  const inflightKey = `${opts.trackId || ""}|${opts.audioUri || ""}|${opts.coverUri || ""}`;
  const existing = localCoverInFlight.get(inflightKey);
  if (existing) return existing;

  const promise = (async (): Promise<string | null> => {
    try {
      const plugin = getMediaStorePluginNative();
      if (!plugin?.getLocalCoverDataUrl) return null;
      const res = await plugin.getLocalCoverDataUrl(opts);
      const dataUrl =
        typeof res?.dataUrl === "string" && res.dataUrl.startsWith("data:image/") ? res.dataUrl : null;
      if (dataUrl) {
        if (opts.trackId) setLocalCoverCacheEntry(opts.trackId, dataUrl);
        if (opts.audioUri) setLocalCoverCacheEntry(`uri:${opts.audioUri}`, dataUrl);
        if (opts.coverUri) setLocalCoverCacheEntry(`cover:${opts.coverUri}`, dataUrl);
      }
      return dataUrl;
    } catch {
      return null;
    } finally {
      localCoverInFlight.delete(inflightKey);
    }
  })();

  localCoverInFlight.set(inflightKey, promise);
  return promise;
}

export async function saveLocalDeviceCover(
  trackId: string,
  coverBlob: Blob,
): Promise<string | null> {
  if (!trackId || !(coverBlob instanceof Blob) || coverBlob.size <= 0 || coverBlob.size > 2 * 1024 * 1024) {
    return null;
  }
  try {
    const plugin = getMediaStorePluginNative();
    if (!plugin?.saveLocalCover) return null;
    const coverBase64 = await blobToBase64(coverBlob);
    if (!coverBase64) return null;
    const res = await plugin.saveLocalCover({ trackId, coverBase64 });
    if (res?.success) {
      const normalizedDataUrl = coverBase64.startsWith("data:image/")
        ? coverBase64
        : `data:image/jpeg;base64,${coverBase64}`;
      if (localCoverDataUrlCache.size >= MAX_LOCAL_COVER_DATA_URLS) {
        const oldest = localCoverDataUrlCache.keys().next().value;
        if (oldest) localCoverDataUrlCache.delete(oldest);
      }
      localCoverDataUrlCache.set(trackId, normalizedDataUrl);
      return res.coverUri || normalizedDataUrl;
    }
    return null;
  } catch {
    return null;
  }
}

export async function saveLocalDeviceLyrics(trackId: string, lyrics: unknown): Promise<boolean> {
  if (!trackId || !lyrics) return false;
  try {
    const plugin = getMediaStorePluginNative();
    if (!plugin?.saveLocalLyrics) return false;
    const res = await plugin.saveLocalLyrics({
      trackId,
      lyricsJson: JSON.stringify(lyrics),
    });
    return Boolean(res?.success);
  } catch {
    return false;
  }
}

export async function getLocalDeviceLyrics<T>(trackId: string): Promise<T | null> {
  if (!trackId) return null;
  try {
    const plugin = getMediaStorePluginNative();
    if (!plugin?.getLocalLyrics) return null;
    const res = await plugin.getLocalLyrics({ trackId });
    if (typeof res?.lyricsJson === "string" && res.lyricsJson.trim()) {
      return JSON.parse(res.lyricsJson) as T;
    }
    return null;
  } catch {
    return null;
  }
}

export async function embedTagsIntoLocalAudioNative(opts: {
  trackId?: string;
  publicUri?: string;
  privateUri?: string;
  fileName?: string;
  title?: string;
  artist?: string;
  album?: string;
  coverBlob?: Blob;
  lyricsText?: string;
}): Promise<boolean> {
  try {
    const plugin = getMediaStorePluginNative();
    if (!plugin?.embedTagsIntoAudioFile) return false;
    let coverBase64 = "";
    if (opts.coverBlob instanceof Blob && opts.coverBlob.size > 0 && opts.coverBlob.size <= 2 * 1024 * 1024) {
      coverBase64 = (await blobToBase64(opts.coverBlob).catch(() => "")) || "";
    }
    const res = await plugin.embedTagsIntoAudioFile({
      trackId: opts.trackId || "",
      publicUri: opts.publicUri || "",
      privateUri: opts.privateUri || "",
      fileName: opts.fileName || "",
      title: opts.title || "",
      artist: opts.artist || "",
      album: opts.album || "Soundify",
      coverBase64,
      lyricsText: opts.lyricsText || "",
    });
    return Boolean(res?.success);
  } catch {
    return false;
  }
}

export async function getEmbeddedLyricsFromAudio(audioUri: string): Promise<string | null> {
  if (!audioUri || (!audioUri.startsWith("content://") && !audioUri.startsWith("file://"))) return null;
  try {
    const plugin = getMediaStorePluginNative();
    if (!plugin?.getEmbeddedLyricsFromAudio) return null;
    const res = await plugin.getEmbeddedLyricsFromAudio({ audioUri });
    return typeof res?.lyricsText === "string" && res.lyricsText.trim() ? res.lyricsText.trim() : null;
  } catch {
    return null;
  }
}

export async function deleteNativeOfflineFiles(
  target:
    | string
    | {
        trackId: string;
        extraTrackIds?: string[];
        audioUri?: string;
        fileName?: string;
        title?: string;
        artist?: string;
      },
): Promise<boolean> {
  const payload =
    typeof target === "string"
      ? { trackId: target }
      : target;
  if (!payload || (!payload.trackId && !payload.audioUri && !payload.fileName)) {
    return false;
  }
  if (payload.trackId) {
    localCoverDataUrlCache.delete(payload.trackId);
  }
  if (Array.isArray(payload.extraTrackIds)) {
    for (const eid of payload.extraTrackIds) {
      if (eid) localCoverDataUrlCache.delete(eid);
    }
  }
  try {
    const plugin = getMediaStorePluginNative();
    if (plugin?.deleteOfflineFiles) {
      const res = await plugin.deleteOfflineFiles(payload);
      return res && typeof res === "object" && "success" in res ? res.success !== false : true;
    }
  } catch {}
  return false;
}

export async function deleteAllNativeOfflineFiles(): Promise<boolean> {
  localCoverDataUrlCache.clear();
  try {
    const plugin = getMediaStorePluginNative();
    if (plugin?.deleteAllOfflineFiles) {
      const res = await plugin.deleteAllOfflineFiles();
      return res && typeof res === "object" && "success" in res ? res.success !== false : true;
    }
  } catch {}
  return false;
}

const EXPORTED_TRACKS_STORAGE_KEY = "soundify_exported_track_ids";
const memoryExportedSet = new Set<string>();

/**
 * Returns the set of track IDs that have been exported/saved to device storage.
 */
export function getExportedTrackIds(): Set<string> {
  const combined = new Set<string>(memoryExportedSet);
  try {
    if (typeof localStorage !== "undefined") {
      const raw = localStorage.getItem(EXPORTED_TRACKS_STORAGE_KEY);
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) {
          for (const id of arr) {
            combined.add(String(id));
          }
        }
      }
    }
  } catch {}
  return combined;
}

/**
 * Checks whether a track was previously exported to device storage.
 */
export function isTrackExported(trackId: string): boolean {
  if (!trackId) return false;
  return getExportedTrackIds().has(trackId);
}

/**
 * Marks a track as exported in local storage.
 */
export function markTrackAsExported(trackId: string): void {
  if (!trackId) return;
  memoryExportedSet.add(trackId);
  try {
    if (typeof localStorage !== "undefined") {
      const set = getExportedTrackIds();
      set.add(trackId);
      localStorage.setItem(EXPORTED_TRACKS_STORAGE_KEY, JSON.stringify(Array.from(set)));
    }
  } catch {}
}

/**
 * Removes a track ID from the exported tracking set so future downloads/exports work cleanly.
 */
export function unmarkTrackAsExported(trackId: string): void {
  if (!trackId) return;
  memoryExportedSet.delete(trackId);
  try {
    if (typeof localStorage !== "undefined") {
      const set = getExportedTrackIds();
      if (set.delete(trackId)) {
        localStorage.setItem(EXPORTED_TRACKS_STORAGE_KEY, JSON.stringify(Array.from(set)));
      }
    }
  } catch {}
}

/**
 * Clears exported tracking memory (useful for testing or cache resets).
 */
export function clearExportedTrackMemory(): void {
  memoryExportedSet.clear();
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.removeItem(EXPORTED_TRACKS_STORAGE_KEY);
    }
  } catch {}
}

/**
 * Converts a Blob to a standard Base64 string.
 * Supports modern Blob.arrayBuffer() across both Browser and Node runtimes,
 * with fallback to FileReader when available.
 */
export async function blobToBase64(blob: Blob): Promise<string> {
  if (typeof blob.arrayBuffer === "function") {
    const arrayBuffer = await blob.arrayBuffer();
    if (typeof Buffer !== "undefined") {
      return Buffer.from(arrayBuffer).toString("base64");
    }
    const bytes = new Uint8Array(arrayBuffer);
    const chunkSize = 0x2000;
    const chunks: string[] = [];
    for (let i = 0; i < bytes.byteLength; i += chunkSize) {
      chunks.push(String.fromCharCode(...bytes.subarray(i, Math.min(bytes.byteLength, i + chunkSize))));
    }
    const binary = chunks.join("");
    if (typeof btoa === "function") {
      return btoa(binary);
    }
  }

  if (typeof FileReader !== "undefined") {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const res = reader.result as string;
        if (res) {
          // Strip data URI scheme prefix (e.g. "data:audio/mpeg;base64,...")
          const commaIdx = res.indexOf(",");
          resolve(commaIdx >= 0 ? res.slice(commaIdx + 1) : res);
        } else {
          reject(new Error("Failed to convert blob to base64"));
        }
      };
      reader.onerror = () => reject(reader.error || new Error("Blob reading failed"));
      reader.readAsDataURL(blob);
    });
  }

  throw new Error("Neither Blob.arrayBuffer nor FileReader is available");
}

/**
 * Sanitizes a track title and artist name into a safe file name.
 */
export function getExportFileName(track: Track): string {
  const artist = (track.artistName || track.artistNameFa || "Soundify")
    .trim()
    .replace(/[\\/:*?"<>|]/g, "_");
  const title = (track.title || track.titleFa || `Track_${track.id}`)
    .trim()
    .replace(/[\\/:*?"<>|]/g, "_");
  return `${artist} - ${title}.mp3`;
}

/**
 * Triggers standard browser download fallback for Web / PWA / Browser environments.
 */
function triggerWebBlobDownload(blob: Blob, fileName: string): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return false;
  }
  try {
    const blobUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = blobUrl;
    link.download = fileName;
    link.rel = "noopener noreferrer";
    link.style.display = "none";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => {
      try {
        URL.revokeObjectURL(blobUrl);
      } catch {}
    }, 5000);
    return true;
  } catch {
    return false;
  }
}

/**
 * Exports a track to the device's public storage.
 *
 * 1. Resolves the audio Blob (from local IndexedDB storage or network stream).
 * 2. If running inside native Android APK wrapper, uses MediaStorePlugin to write
 *    directly into Android's public Music/Soundify directory and triggers MediaScanner.
 * 3. In Web/PWA or upon native failure, initiates a standard browser file download
 *    which saves directly to the user's phone "Download" directory.
 */
function uint8ToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
  }
  const subChunkSize = 0x2000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.byteLength; i += subChunkSize) {
    parts.push(String.fromCharCode(...bytes.subarray(i, Math.min(bytes.byteLength, i + subChunkSize))));
  }
  return btoa(parts.join(""));
}

async function streamBlobToNativePlugin(
  plugin: NonNullable<ReturnType<typeof getMediaStorePluginNative>>,
  audioBlob: Blob,
  meta: {
    fileName: string;
    trackId: string;
    coverBase64: string;
    lyricsText: string;
    title: string;
    artist: string;
    album: string;
    mimeType: string;
  },
): Promise<{
  success: boolean;
  alreadyExists?: boolean;
  path?: string;
  uri?: string;
  privateUri?: string;
} | null> {
  if (
    typeof plugin.beginAudioUpload === "function" &&
    typeof plugin.appendAudioChunk === "function" &&
    typeof plugin.finishAudioUpload === "function"
  ) {
    const { uploadId } = await plugin.beginAudioUpload();
    if (!uploadId) return null;
    const CHUNK_BYTES = 256 * 1024;
    const total = audioBlob.size;
    for (let offset = 0; offset < total; offset += CHUNK_BYTES) {
      const slice = audioBlob.slice(offset, Math.min(total, offset + CHUNK_BYTES));
      const buf = await slice.arrayBuffer();
      const b64 = uint8ToBase64(new Uint8Array(buf));
      await plugin.appendAudioChunk({ uploadId, base64: b64 });
    }
    return plugin.finishAudioUpload({ uploadId, ...meta });
  }
  if (typeof plugin.saveAudioToDevice === "function") {
    const base64Data = await blobToBase64(audioBlob);
    return plugin.saveAudioToDevice({ base64: base64Data, ...meta });
  }
  return null;
}

export async function exportTrackToDeviceStorage(
  track: Track,
  providedBlob?: Blob,
  providedCoverBlob?: Blob,
  providedLyricsText?: string,
): Promise<ExportResult> {
  if (!track || !track.id) {
    return { success: false, method: "web-download", error: "Invalid track data" };
  }

  const fileName = getExportFileName(track);
  const cleanLyricsText = (providedLyricsText || "").trim();

  // Prevent duplicate exports only if NOT saving initial permanent offline copy or adding cover/lyrics tags
  if (isTrackExported(track.id) && !providedCoverBlob && !cleanLyricsText) {
    return {
      success: true,
      alreadyExists: true,
      method: isAndroidNative() ? "native-mediastore" : "web-download",
      path: `Music/Soundify/${fileName}`,
    };
  }

  // 1. Resolve Audio Blob
  let audioBlob: Blob | undefined = providedBlob;
  if (!audioBlob) {
    try {
      const record = await getDownloadedTrack(track.id);
      if (record && record.audioBlob instanceof Blob && record.audioBlob.size > 0) {
        audioBlob = record.audioBlob;
      }
    } catch {}
  }

  // If still not available from offline storage, attempt fetching from network
  if (!audioBlob && track.audioUrl) {
    try {
      const streamUrl = resolveMediaUrl(track.audioUrl);
      const res = await fetch(streamUrl);
      if (res.ok) {
        audioBlob = await res.blob();
      }
    } catch {}
  }

  if (!audioBlob) {
    return {
      success: false,
      method: "web-download",
      error: "Could not retrieve audio stream for this track",
    };
  }

  // 2. If running in native Android APK, stream in 256KB chunks to prevent WebView/JVM OOM crashes
  if (isAndroidNative()) {
    try {
      const mediaStorePlugin = getMediaStorePluginNative();

      if (mediaStorePlugin) {
        let coverBase64 = "";
        if (providedCoverBlob instanceof Blob && providedCoverBlob.size > 0 && providedCoverBlob.size <= 1.5 * 1024 * 1024) {
          try {
            coverBase64 = await blobToBase64(providedCoverBlob);
          } catch {}
        }
        const result = await streamBlobToNativePlugin(mediaStorePlugin, audioBlob, {
          fileName,
          trackId: track.id,
          coverBase64,
          lyricsText: cleanLyricsText,
          title: track.title || "",
          artist: track.artistName || "",
          album: track.album || "Soundify",
          mimeType: "audio/mpeg",
        });

        if (result && result.success) {
          markTrackAsExported(track.id);
          if (!result.alreadyExists) {
            void triggerHapticFeedback("downloadComplete");
          }
          return {
            success: true,
            alreadyExists: Boolean(result.alreadyExists),
            method: "native-mediastore",
            path: result.path || `Music/Soundify/${fileName}`,
            uri: result.uri,
            privateUri: result.privateUri,
          };
        }
      }
    } catch (nativeErr) {
      // Fallback to web blob download if native plugin throws
      console.warn("Native MediaStore export failed, falling back to web download:", nativeErr);
    }
  }

  // 3. Web / PWA / Fallback Download Trigger
  const webSuccess = triggerWebBlobDownload(audioBlob, fileName);
  if (webSuccess) {
    markTrackAsExported(track.id);
    void triggerHapticFeedback("downloadComplete");
    return {
      success: true,
      method: "web-download",
      path: fileName,
    };
  }

  return {
    success: false,
    method: "web-download",
    error: "Browser blocked or failed file download",
  };
}

export async function saveNativePlaylistsBackupJson(playlistsJson: string): Promise<boolean> {
  if (!playlistsJson) return false;
  try {
    const plugin = getMediaStorePluginNative();
    if (!plugin?.saveCustomPlaylistsBackup) return false;
    const res = await plugin.saveCustomPlaylistsBackup({ playlistsJson });
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}

export async function readNativePlaylistsBackupJson(): Promise<string | null> {
  try {
    const plugin = getMediaStorePluginNative();
    if (!plugin?.getCustomPlaylistsBackup) return null;
    const res = await plugin.getCustomPlaylistsBackup();
    if (res?.ok && typeof res.playlistsJson === "string" && res.playlistsJson.trim()) {
      return res.playlistsJson;
    }
    return null;
  } catch {
    return null;
  }
}

export interface NativeLyricVideoExportOptions {
  trackId?: string;
  audioUrl?: string;
  coverUrl?: string;
  coverBase64?: string;
  authToken?: string;
  title: string;
  artist: string;
  startMs: number;
  durationMs: number;
  theme: "glass" | "vibrant" | "obsidian" | "minimal";
  lyrics: Array<{ timeMs: number; text: string; translation?: string }>;
  saveToGallery?: boolean;
}

export interface NativeLyricVideoExportResult {
  success: boolean;
  filePath?: string;
  fileName?: string;
  contentUri?: string;
  gallerySaved?: boolean;
  hasAudio?: boolean;
}

export async function exportNativeLyricVideo(
  options: NativeLyricVideoExportOptions,
): Promise<NativeLyricVideoExportResult> {
  const plugin = getMediaStorePluginNative();
  if (!plugin?.exportLyricVideo) {
    throw new Error("Native lyric video exporter requires Android app");
  }
  const res = await plugin.exportLyricVideo(options);
  return {
    success: Boolean(res?.success),
    filePath: res?.filePath,
    fileName: res?.fileName,
    contentUri: res?.contentUri,
    gallerySaved: Boolean(res?.gallerySaved),
    hasAudio: Boolean(res?.hasAudio),
  };
}

export async function fetchNativeImageAsDataUrl(
  url?: string,
  options?: { authToken?: string; trackId?: string },
): Promise<string | null> {
  const plugin = getMediaStorePluginNative();
  if (!plugin?.fetchImageAsDataUrl) return null;
  try {
    const res = await plugin.fetchImageAsDataUrl({
      url: url || "",
      authToken: options?.authToken || "",
      trackId: options?.trackId || "",
    });
    return res?.dataUrl && res.dataUrl.startsWith("data:") ? res.dataUrl : null;
  } catch {
    return null;
  }
}

export async function saveNativeStoryImage(
  base64DataUrl: string,
  fileName: string,
): Promise<{ success: boolean; filePath?: string; contentUri?: string }> {
  const plugin = getMediaStorePluginNative();
  if (!plugin?.saveImageToGallery) {
    return { success: false };
  }
  const res = await plugin.saveImageToGallery({ base64DataUrl, fileName });
  return {
    success: Boolean(res?.success),
    filePath: res?.filePath,
    contentUri: res?.contentUri,
  };
}

export async function shareNativeMediaFile(
  filePath: string,
  mimeType: "video/mp4" | "image/png",
  title: string,
): Promise<boolean> {
  const plugin = getMediaStorePluginNative();
  if (!plugin?.shareMediaFile) return false;
  try {
    const res = await plugin.shareMediaFile({ filePath, mimeType, title });
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}

export async function uploadNativeLocalRelayTrack(options: {
  uri: string;
  coverUri?: string;
  coverBase64?: string;
  uploadUrl: string;
  authToken: string;
  deviceId: string;
  title?: string;
  artistName?: string;
  album?: string;
  durationSec?: number;
}): Promise<{ ok: boolean; relayId?: string; expiresAt?: number; track?: Track }> {
  const plugin = getMediaStorePluginNative();
  if (!plugin?.uploadLocalRelayTrack) {
    throw new Error("Native local relay uploader requires Android app");
  }
  const res = await plugin.uploadLocalRelayTrack(options);
  return {
    ok: Boolean(res?.ok && res?.track),
    relayId: res?.relayId,
    expiresAt: res?.expiresAt,
    track: res?.track,
  };
}

export function subscribeLyricVideoProgress(
  listener: (data: { progress: number; stage?: string }) => void,
): () => void {
  const plugin = getMediaStorePluginNative();
  if (!plugin?.addListener) return () => {};
  try {
    const handlePromise = plugin.addListener("lyricVideoProgress", (ev) => {
      listener({
        progress: typeof ev.progress === "number" ? ev.progress : 0,
        stage: ev.stage,
      });
    });
    return () => {
      try {
        if (handlePromise && "then" in handlePromise) {
          void (handlePromise as Promise<{ remove: () => Promise<void> }>)
            .then((h) => h.remove())
            .catch(() => {});
        } else if (handlePromise && "remove" in handlePromise) {
          (handlePromise as { remove: () => void }).remove();
        }
      } catch {}
    };
  } catch {
    return () => {};
  }
}
