/**
 * Client-side Direct YouTube InnerTube Bridge for Android
 *
 * Offloads YouTube search and direct audio stream resolution from the Soundify
 * backend onto the user's Android device via `YouTubeDirectPlugin` while gating
 * access strictly against the user's server-issued global search permission.
 */

import { isAndroidNative } from "./androidBridge";
import {
  MOTION_ARTWORK_QUALITY_CHANGED_EVENT,
  getMotionArtworkQuality,
  normalizeMotionArtworkQuality,
  type MotionArtworkQuality,
} from "./motionArtwork";
import { recordExternalFailure } from "./networkErrorClassifier";
import type { Track, User } from "./types";

export interface ExternalPlaylistSearchItem {
  id: string;
  title: string;
  creator: string;
  coverUrl: string;
  trackCount: number;
  pageUrl: string;
  source: "youtube" | "soundcloud" | "spotify" | "deezer" | "apple";
}

export interface YouTubeDirectSearchItem {
  id: string;
  videoId: string;
  title: string;
  artistName: string;
  durationSec: number;
  coverUrl: string;
  pageUrl: string;
  source: "youtube";
  releaseDate?: string;
  isExplicit?: boolean;
}

export interface YouTubeDirectStreamResult {
  ok: boolean;
  url: string;
  mimeType: string;
  bitrate: number;
  contentLength: number;
  durationSec: number;
  userAgent: string;
  title: string;
  artist: string;
  coverUrl: string;
}

export interface SoundCloudDirectStreamResult {
  ok: boolean;
  url: string;
  mimeType: string;
  protocol: string;
  durationSec: number;
  userAgent: string;
}

interface YouTubeDirectNativePlugin {
  search?: (options: { query: string; limit?: number }) => Promise<{
    ok?: boolean;
    results?: YouTubeDirectSearchItem[];
  }>;
  searchSoundCloud?: (options: { query: string; limit?: number }) => Promise<{
    ok?: boolean;
    results?: Array<{
      id: string;
      title: string;
      artistName: string;
      durationSec: number;
      coverUrl: string;
      pageUrl: string;
      source: "soundcloud";
    }>;
  }>;
  resolveStream?: (options: {
    videoId: string;
    forceRefresh?: boolean;
    preferProgressive?: boolean;
  }) => Promise<YouTubeDirectStreamResult>;
  resolveVideoCanvas?: (options: {
    videoId: string;
    title?: string;
    artist?: string;
    durationSec?: number;
    quality?: MotionArtworkQuality;
    forceRefresh?: boolean;
    cacheOnly?: boolean;
  }) => Promise<{ ok?: boolean; found?: boolean; url?: string; source?: string; transient?: boolean; cached?: boolean; cacheMiss?: boolean }>;
  invalidateStream?: (options: { videoId?: string; soundcloudUrl?: string }) => Promise<{ ok?: boolean }>;
  resolveSoundCloudStream?: (options: { url: string; forceRefresh?: boolean }) => Promise<SoundCloudDirectStreamResult>;
  prefetchStream?: (options: { videoId?: string; soundcloudUrl?: string; monochromeUrl?: string }) => Promise<{ ok?: boolean }>;
  searchYouTubeArtistTracks?: (options: { artist: string; limit?: number }) => Promise<{
    ok?: boolean;
    results?: YouTubeDirectSearchItem[];
  }>;
  searchSoundCloudArtistTracks?: (options: {
    artist: string;
    knownTitles?: string[];
    limit?: number;
  }) => Promise<{
    ok?: boolean;
    verifiedCreator?: boolean;
    results?: Array<{
      id: string;
      title: string;
      artistName: string;
      durationSec: number;
      coverUrl: string;
      pageUrl: string;
      releaseDate?: string;
      source: "soundcloud";
    }>;
  }>;
  resolveSoundCloudLink?: (options: { url: string }) => Promise<{
    ok?: boolean;
    kind?: "track" | "playlist";
    playlist?: {
      id?: string;
      title?: string;
      creator?: string;
      coverUrl?: string;
      source?: string;
      sourceUrl?: string;
    };
    tracks?: Array<{
      id: string;
      title: string;
      artistName: string;
      durationSec: number;
      coverUrl: string;
      pageUrl: string;
      releaseDate?: string;
      source?: string;
    }>;
  }>;
  searchAppleDirect?: (options: { query: string; limit?: number }) => Promise<{
    ok?: boolean;
    results?: Array<{
      id: string;
      title: string;
      artistName: string;
      album?: string;
      durationSec: number;
      coverUrl: string;
      pageUrl: string;
      releaseDate?: string;
      isExplicit?: boolean;
      source?: string;
    }>;
  }>;
  searchDeezerDirect?: (options: { query: string; limit?: number }) => Promise<{
    ok?: boolean;
    results?: Array<{
      id: string;
      title: string;
      artistName: string;
      album?: string;
      durationSec: number;
      coverUrl: string;
      pageUrl: string;
      isExplicit?: boolean;
      source?: string;
    }>;
  }>;
  searchPlaylistsDirect?: (options: { query: string; source?: string; limit?: number }) => Promise<{
    ok?: boolean;
    results?: ExternalPlaylistSearchItem[];
  }>;
  resolveYouTubePlaylistDirect?: (options: { playlistId: string }) => Promise<{
    ok?: boolean;
    playlist?: {
      id?: string;
      title?: string;
      creator?: string;
      coverUrl?: string;
      source?: string;
      sourceUrl?: string;
    };
    tracks?: YouTubeDirectSearchItem[];
  }>;
  searchDirectPortals?: (options: { query: string; limit?: number }) => Promise<{
    ok?: boolean;
    results?: Array<{
      id: string;
      title: string;
      artistName: string;
      album?: string;
      durationSec: number;
      coverUrl: string;
      pageUrl: string;
      audioUrl?: string;
      source?: string;
    }>;
  }>;
  resolveDirectPortalAudio?: (options: { pageUrl: string }) => Promise<{
    ok?: boolean;
    audioUrl?: string;
  }>;
  searchMonochromeDirect?: (options: { query: string; limit?: number }) => Promise<{
    ok?: boolean;
    results?: Array<{
      id: string;
      trackId?: string;
      title: string;
      artistName: string;
      album?: string;
      durationSec: number;
      coverUrl: string;
      audioUrl: string;
      pageUrl: string;
      isrc?: string;
      isExplicit?: boolean;
      source?: string;
    }>;
  }>;
  probeDirectUrl?: (options: { url: string; timeoutMs?: number }) => Promise<{ ok?: boolean }>;
  searchJioSaavnDirect?: (options: { query: string; limit?: number }) => Promise<{
    ok?: boolean;
    results?: Array<{
      id: string;
      trackId?: string;
      title: string;
      artistName: string;
      album?: string;
      durationSec: number;
      coverUrl?: string;
      audioUrl: string;
      pageUrl?: string;
      isExplicit?: boolean;
      quality?: string;
      source?: string;
    }>;
  }>;
  fetchTrackRadioDirect?: (options: {
    title?: string;
    artist?: string;
    source?: string;
    trackId?: string;
    pageUrl?: string;
    youtubeId?: string;
    limit?: number;
  }) => Promise<{
    ok?: boolean;
    inferredGenre?: string;
    tracks?: Array<{
      id: string;
      videoId?: string;
      title: string;
      artistName: string;
      album?: string;
      durationSec: number;
      coverUrl?: string;
      pageUrl?: string;
      source?: string;
      genre?: string;
      provider?: string;
    }>;
  }>;
  getYouTubeAuthStatus?: () => Promise<{ ok?: boolean; signedIn?: boolean; botBlocked?: boolean }>;
  openYouTubeSignIn?: () => Promise<{ ok?: boolean; signedIn?: boolean }>;
  clearYouTubeSignIn?: () => Promise<{ ok?: boolean; signedIn?: boolean }>;
  clearCanvasNegativeCache?: () => Promise<{ ok?: boolean }>;
}

const GLOBAL_ACCESS_CACHE_TTL_MS = 5 * 60 * 1000;
const GLOBAL_ACCESS_PERSIST_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const GLOBAL_ACCESS_STORAGE_KEY = "soundify_global_access_v1";

interface CachedGlobalAccess {
  allowed: boolean;
  checkedAt: number;
  userId?: string;
}

let cachedGlobalAccess: CachedGlobalAccess | null = null;
let backgroundAccessRefreshInFlight = false;

function readPersistedGlobalAccess(): CachedGlobalAccess | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage?.getItem(GLOBAL_ACCESS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedGlobalAccess>;
    if (
      parsed &&
      typeof parsed.allowed === "boolean" &&
      typeof parsed.checkedAt === "number" &&
      Date.now() - parsed.checkedAt < GLOBAL_ACCESS_PERSIST_TTL_MS
    ) {
      return {
        allowed: parsed.allowed,
        checkedAt: parsed.checkedAt,
        userId: typeof parsed.userId === "string" ? parsed.userId : undefined,
      };
    }
  } catch {}
  return null;
}

function writePersistedGlobalAccess(entry: CachedGlobalAccess): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage?.setItem(GLOBAL_ACCESS_STORAGE_KEY, JSON.stringify(entry));
  } catch {}
}

export function seedGlobalSearchAccess(allowed: boolean, userId?: string): void {
  const entry: CachedGlobalAccess = {
    allowed: Boolean(allowed),
    checkedAt: Date.now(),
    userId,
  };
  cachedGlobalAccess = entry;
  writePersistedGlobalAccess(entry);
}

export function hasPersistedGlobalAccess(): boolean {
  if (!cachedGlobalAccess) {
    const persisted = readPersistedGlobalAccess();
    if (persisted) {
      cachedGlobalAccess = persisted;
    }
  }
  return Boolean(cachedGlobalAccess?.allowed);
}

export function clearGlobalAccessCache(): void {
  cachedGlobalAccess = null;
  backgroundAccessRefreshInFlight = false;
  if (typeof window !== "undefined") {
    try {
      window.localStorage?.removeItem(GLOBAL_ACCESS_STORAGE_KEY);
    } catch {}
  }
}

function getYouTubeDirectNativePlugin(): YouTubeDirectNativePlugin | null {
  if (!isAndroidNative()) return null;
  const win =
    typeof window !== "undefined"
      ? window
      : (globalThis as unknown as { window?: Window & typeof globalThis }).window;
  const plugins = win?.Capacitor?.Plugins as Record<string, unknown> | undefined;
  return (plugins?.YouTubeDirect as YouTubeDirectNativePlugin) || null;
}

export function isYouTubeDirectAvailable(): boolean {
  const plugin = getYouTubeDirectNativePlugin();
  return Boolean(plugin?.search && plugin?.resolveStream);
}

export function hasGlobalSearchPrivilege(user: User | null | undefined): boolean {
  if (!user) return false;
  return Boolean(user.canAccessGlobalSearch || user.role === "admin" || user.isAdmin);
}

/**
 * Verifies against the Soundify server whether the current authenticated user
 * has permission to use Global Search (cached for 5 minutes; once granted,
 * subsequent checks return immediately and revalidate silently in background).
 */
export async function verifyGlobalSearchAccessFromServer(
  fetchMe: () => Promise<{ user: User | null }>,
  forceRefresh = false,
): Promise<boolean> {
  const now = Date.now();
  if (!forceRefresh && !cachedGlobalAccess) {
    const persisted = readPersistedGlobalAccess();
    if (persisted) {
      cachedGlobalAccess = persisted;
    }
  }

  if (!forceRefresh && cachedGlobalAccess) {
    if (now - cachedGlobalAccess.checkedAt < GLOBAL_ACCESS_CACHE_TTL_MS) {
      return cachedGlobalAccess.allowed;
    }
    if (cachedGlobalAccess.allowed) {
      if (!backgroundAccessRefreshInFlight) {
        backgroundAccessRefreshInFlight = true;
        void fetchMe()
          .then((res) => {
            const nextEntry: CachedGlobalAccess = {
              allowed: hasGlobalSearchPrivilege(res?.user),
              checkedAt: Date.now(),
              userId: res?.user?.id,
            };
            cachedGlobalAccess = nextEntry;
            writePersistedGlobalAccess(nextEntry);
          })
          .catch(() => {})
          .finally(() => {
            backgroundAccessRefreshInFlight = false;
          });
      }
      return true;
    }
  }

  let res: { user: User | null };
  try {
    res = await fetchMe();
  } catch (err: unknown) {
    const status = (err as { status?: number })?.status;
    const code = (err as { code?: string })?.code;
    const msg = err instanceof Error ? err.message : String(err || "");
    const isExplicitRejection =
      status === 401 ||
      status === 403 ||
      status === 426 ||
      code === "GLOBAL_SEARCH_ACCESS_REQUIRED" ||
      code === "APP_UPDATE_REQUIRED" ||
      msg.includes("GLOBAL_SEARCH_ACCESS_REQUIRED") ||
      msg.includes("APP_UPDATE_REQUIRED") ||
      /\b(?:401|403|426)\b/.test(msg);

    if (isExplicitRejection) {
      throw err;
    }

    const fallback = cachedGlobalAccess || readPersistedGlobalAccess();
    if (fallback?.allowed) {
      cachedGlobalAccess = fallback;
      return true;
    }
    throw err;
  }

  const allowed = hasGlobalSearchPrivilege(res?.user);
  const nextEntry: CachedGlobalAccess = {
    allowed,
    checkedAt: now,
    userId: res?.user?.id,
  };
  cachedGlobalAccess = nextEntry;
  writePersistedGlobalAccess(nextEntry);
  return allowed;
}

export function normalizeYouTubeDirectItemToTrack(item: YouTubeDirectSearchItem): Track {
  const videoId = String(item.videoId || "").trim();
  const canonicalUrl = item.pageUrl || (videoId ? `https://www.youtube.com/watch?v=${videoId}` : "");
  const trackId = item.id || (videoId ? `ext-youtube-${videoId}` : `ext-youtube-${Date.now()}`);
  const title = (item.title || "YouTube Audio").trim();
  const artist = (item.artistName || "YouTube").trim();
  const coverUrl = item.coverUrl || (videoId ? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` : "");
  const durationSec = Math.max(1, Number(item.durationSec) || 180);

  return {
    id: trackId,
    title,
    titleFa: title,
    artistId: `ext-yt-${artist.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 32) || "youtube"}`,
    artistName: artist,
    artistNameFa: artist,
    artistAvatarColor: "#EF4444",
    album: "YouTube Audio",
    albumFa: "صوتی یوتیوب",
    genre: "YouTube Stream",
    mood: "YouTube",
    durationSec,
    audioUrl: `/api/stream/external?url=${encodeURIComponent(canonicalUrl)}&id=${encodeURIComponent(trackId)}&title=${encodeURIComponent(title)}&artist=${encodeURIComponent(artist)}`,
    coverUrl,
    accentColor: "#EF4444",
    waveform: [0.35, 0.58, 0.72, 0.45, 0.8, 0.63, 0.48, 0.7, 0.54, 0.62],
    hasLyrics: false,
    lyricsSource: "none",
    playsCount: 0,
    likesCount: 0,
    repostsCount: 0,
    likedByMe: false,
    repostedByMe: false,
    uploadedBy: "youtube",
    createdAt: item.releaseDate || new Date().toISOString(),
    ...(item.releaseDate ? { releaseDate: item.releaseDate } : {}),
    source: "youtube",
    pageUrl: canonicalUrl,
    qualityLabel: "YouTube High",
    isExplicit: Boolean(item.isExplicit),
  };
}

export async function searchYouTubeDirect(query: string, limit = 24): Promise<Track[] | null> {
  const plugin = getYouTubeDirectNativePlugin();
  if (!plugin?.search) return null;
  const cleanQ = query.trim();
  if (cleanQ.length < 2) return [];

  try {
    const timeoutPromise = new Promise<null>((resolve) => {
      setTimeout(() => resolve(null), 9500);
    });
    const res = await Promise.race([
      plugin.search({ query: cleanQ, limit }),
      timeoutPromise,
    ]);
    if (!res?.ok || !Array.isArray(res.results)) return null;
    return res.results
      .filter((item) => Boolean(item?.videoId && item?.title))
      .map(normalizeYouTubeDirectItemToTrack);
  } catch {
    return null;
  }
}

export async function invalidateYouTubeStreamCache(options: {
  videoId?: string;
  soundcloudUrl?: string;
}): Promise<void> {
  const plugin = getYouTubeDirectNativePlugin();
  if (!plugin?.invalidateStream) return;
  try {
    await plugin.invalidateStream(options);
  } catch {}
}

export async function resolveYouTubeStreamDirect(
  videoId: string,
  forceRefresh = false,
  preferProgressive = false,
): Promise<YouTubeDirectStreamResult | null> {
  const plugin = getYouTubeDirectNativePlugin();
  if (!plugin?.resolveStream) return null;
  const cleanId = videoId.trim();
  if (!/^[a-zA-Z0-9_-]{11}$/.test(cleanId)) return null;

  try {
    let timedOut = false;
    const timeoutPromise = new Promise<null>((resolve) => {
      setTimeout(() => {
        timedOut = true;
        resolve(null);
      }, forceRefresh ? 12000 : 11000);
    });
    const res = await Promise.race([
      plugin.resolveStream({
        videoId: cleanId,
        forceRefresh,
        ...(preferProgressive ? { preferProgressive: true } : {}),
      }),
      timeoutPromise,
    ]);
    if (res && res.ok && res.url && res.url.startsWith("http")) {
      return res;
    }
    if (timedOut) {
      recordExternalFailure(`ext-yt-${cleanId}`, {
        message: "YouTube stream resolve timed out",
        isOffline: typeof navigator !== "undefined" && navigator.onLine === false,
      });
    }
    return null;
  } catch (err: unknown) {
    recordExternalFailure(`ext-yt-${cleanId}`, {
      message: err instanceof Error ? err.message : String(err || "YouTube resolve failed"),
      isOffline: typeof navigator !== "undefined" && navigator.onLine === false,
    });
    return null;
  }
}

export async function resolveSoundCloudStreamDirect(
  url: string,
  forceRefresh = false,
): Promise<SoundCloudDirectStreamResult | null> {
  const plugin = getYouTubeDirectNativePlugin();
  if (!plugin?.resolveSoundCloudStream) return null;
  const cleanUrl = url.trim();
  if (!cleanUrl || (!cleanUrl.includes("soundcloud.com/") && !cleanUrl.includes("soundcloud.cloud/"))) {
    return null;
  }

  try {
    let timedOut = false;
    const timeoutPromise = new Promise<null>((resolve) => {
      setTimeout(() => {
        timedOut = true;
        resolve(null);
      }, 9000);
    });
    const res = await Promise.race([
      plugin.resolveSoundCloudStream({ url: cleanUrl, forceRefresh }),
      timeoutPromise,
    ]);
    if (res && res.ok && res.url && res.url.startsWith("http")) {
      return res;
    }
    if (timedOut) {
      recordExternalFailure(cleanUrl, {
        message: "SoundCloud stream resolve timed out",
        isOffline: typeof navigator !== "undefined" && navigator.onLine === false,
      });
    }
    return null;
  } catch (err: unknown) {
    recordExternalFailure(cleanUrl, {
      message: err instanceof Error ? err.message : String(err || "SoundCloud resolve failed"),
      isOffline: typeof navigator !== "undefined" && navigator.onLine === false,
    });
    return null;
  }
}

export async function prefetchExternalStreamDirect(options: {
  videoId?: string;
  soundcloudUrl?: string;
  monochromeUrl?: string;
}): Promise<void> {
  const plugin = getYouTubeDirectNativePlugin();
  if (!plugin?.prefetchStream) return;
  try {
    await plugin.prefetchStream(options);
  } catch {}
}

export async function searchYouTubeArtistTracks(artist: string, limit = 24): Promise<Track[] | null> {
  const plugin = getYouTubeDirectNativePlugin();
  if (!plugin?.searchYouTubeArtistTracks) return null;
  const cleanArtist = artist.trim();
  if (cleanArtist.length < 2) return [];

  try {
    const res = await Promise.race([
      plugin.searchYouTubeArtistTracks({ artist: cleanArtist, limit }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 4200)),
    ]);
    if (!res?.ok || !Array.isArray(res.results)) return null;
    return res.results
      .filter((item) => Boolean(item?.videoId && item?.title))
      .map(normalizeYouTubeDirectItemToTrack);
  } catch {
    return null;
  }
}

export async function searchSoundCloudArtistTracks(
  artist: string,
  knownTitles: string[] = [],
  limit = 24,
): Promise<{ verifiedCreator: boolean; tracks: Track[] } | null> {
  const plugin = getYouTubeDirectNativePlugin();
  if (!plugin?.searchSoundCloudArtistTracks) return null;
  const cleanArtist = artist.trim();
  if (cleanArtist.length < 2) return { verifiedCreator: false, tracks: [] };

  try {
    const res = await Promise.race([
      plugin.searchSoundCloudArtistTracks({
        artist: cleanArtist,
        knownTitles: knownTitles.slice(0, 30),
        limit,
      }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 4500)),
    ]);
    if (!res?.ok || !Array.isArray(res.results)) return null;
    if (!res.verifiedCreator) {
      return { verifiedCreator: false, tracks: [] };
    }
    const tracks: Track[] = res.results
      .filter((item) => Boolean(item?.pageUrl && item?.title))
      .map((item) => {
        const cleanId = item.id || `ext-sc-${Date.now()}`;
        const title = item.title.trim();
        const artistName = (item.artistName || cleanArtist).trim();
        const canonicalUrl = item.pageUrl.trim();
        return {
          id: cleanId,
          title,
          titleFa: title,
          artistId: `ext-sc-${artistName.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 32) || "soundcloud"}`,
          artistName,
          artistNameFa: artistName,
          artistAvatarColor: "#F97316",
          album: "SoundCloud",
          albumFa: "ساندکلود",
          genre: "SoundCloud Stream",
          mood: "SoundCloud",
          durationSec: Math.max(1, Number(item.durationSec) || 180),
          audioUrl: `/api/stream/external?url=${encodeURIComponent(canonicalUrl)}&id=${encodeURIComponent(cleanId)}&title=${encodeURIComponent(title)}&artist=${encodeURIComponent(artistName)}`,
          coverUrl: item.coverUrl || "",
          accentColor: "#F97316",
          waveform: [0.35, 0.58, 0.72, 0.45, 0.8, 0.63, 0.48, 0.7, 0.54, 0.62],
          hasLyrics: false,
          lyricsSource: "none",
          playsCount: 0,
          likesCount: 0,
          repostsCount: 0,
          likedByMe: false,
          repostedByMe: false,
          uploadedBy: "soundcloud",
          createdAt: item.releaseDate || new Date().toISOString(),
          releaseDate: item.releaseDate,
          source: "soundcloud",
          pageUrl: canonicalUrl,
          qualityLabel: "SoundCloud High",
        };
      });
    return { verifiedCreator: true, tracks };
  } catch {
    return null;
  }
}

export async function searchSoundCloudDirect(query: string, limit = 6): Promise<Track[] | null> {
  const plugin = getYouTubeDirectNativePlugin();
  if (!plugin?.searchSoundCloud) return null;
  const cleanQ = query.trim();
  if (cleanQ.length < 2) return [];

  try {
    const res = await plugin.searchSoundCloud({ query: cleanQ, limit });
    if (!res?.ok || !Array.isArray(res.results)) return null;
    return res.results
      .filter((item) => Boolean(item?.pageUrl && item?.title))
      .map((item) => {
        const cleanId = item.id || `ext-sc-${Date.now()}`;
        const title = item.title.trim();
        const artist = (item.artistName || "SoundCloud").trim();
        const canonicalUrl = item.pageUrl.trim();
        return {
          id: cleanId,
          title,
          titleFa: title,
          artistId: `ext-sc-${artist.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 32) || "soundcloud"}`,
          artistName: artist,
          artistNameFa: artist,
          artistAvatarColor: "#F97316",
          album: "SoundCloud",
          albumFa: "ساندکلود",
          genre: "SoundCloud Stream",
          mood: "SoundCloud",
          durationSec: Math.max(1, Number(item.durationSec) || 180),
          audioUrl: `/api/stream/external?url=${encodeURIComponent(canonicalUrl)}&id=${encodeURIComponent(cleanId)}&title=${encodeURIComponent(title)}&artist=${encodeURIComponent(artist)}`,
          coverUrl: item.coverUrl || "",
          accentColor: "#F97316",
          waveform: [0.35, 0.58, 0.72, 0.45, 0.8, 0.63, 0.48, 0.7, 0.54, 0.62],
          hasLyrics: false,
          lyricsSource: "none",
          playsCount: 0,
          likesCount: 0,
          repostsCount: 0,
          likedByMe: false,
          repostedByMe: false,
          uploadedBy: "soundcloud",
          createdAt: new Date().toISOString(),
          source: "soundcloud",
          pageUrl: canonicalUrl,
          qualityLabel: "SoundCloud High",
        };
      });
  } catch {
    return null;
  }
}

export async function resolveSoundCloudLinkDirect(rawUrl: string): Promise<{
  kind: "track" | "playlist";
  playlist: {
    id: string;
    title: string;
    creator: string;
    coverUrl: string;
    source: "soundcloud";
    sourceUrl: string;
  };
  tracks: Track[];
} | null> {
  const plugin = getYouTubeDirectNativePlugin();
  if (!plugin?.resolveSoundCloudLink) return null;
  const cleanUrl = (rawUrl || "").trim();
  if (!cleanUrl) return null;

  try {
    const res = await Promise.race([
      plugin.resolveSoundCloudLink({ url: cleanUrl }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 14000)),
    ]);
    if (!res?.ok || !Array.isArray(res.tracks) || res.tracks.length === 0) return null;

    const mapped: Track[] = res.tracks
      .filter((item) => Boolean(item?.title && item?.pageUrl))
      .map((item) => {
        const cleanId = item.id || `ext-sc-${Date.now()}`;
        const title = item.title.trim();
        const artist = (item.artistName || res.playlist?.creator || "SoundCloud").trim();
        const canonicalUrl = item.pageUrl.trim();
        return {
          id: cleanId,
          title,
          titleFa: title,
          artistId: `ext-sc-${artist.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 32) || "soundcloud"}`,
          artistName: artist,
          artistNameFa: artist,
          artistAvatarColor: "#F97316",
          album: res.playlist?.title || "SoundCloud",
          albumFa: res.playlist?.title || "ساندکلود",
          genre: "SoundCloud Stream",
          mood: "SoundCloud",
          durationSec: Math.max(1, Number(item.durationSec) || 180),
          audioUrl: `/api/stream/external?url=${encodeURIComponent(canonicalUrl)}&id=${encodeURIComponent(cleanId)}&title=${encodeURIComponent(title)}&artist=${encodeURIComponent(artist)}`,
          coverUrl: item.coverUrl || res.playlist?.coverUrl || "",
          accentColor: "#F97316",
          waveform: [0.35, 0.58, 0.72, 0.45, 0.8, 0.63, 0.48, 0.7, 0.54, 0.62],
          hasLyrics: false,
          lyricsSource: "none",
          playsCount: 0,
          likesCount: 0,
          repostsCount: 0,
          likedByMe: false,
          repostedByMe: false,
          uploadedBy: "soundcloud",
          createdAt: item.releaseDate || new Date().toISOString(),
          releaseDate: item.releaseDate,
          source: "soundcloud",
          pageUrl: canonicalUrl,
          qualityLabel: "SoundCloud High",
        };
      });

    if (mapped.length === 0) return null;
    const plCover = res.playlist?.coverUrl || mapped[0].coverUrl || "";
    return {
      kind: res.kind === "playlist" ? "playlist" : "track",
      playlist: {
        id: res.playlist?.id || `ext-pl-sc-${Date.now()}`,
        title: res.playlist?.title || mapped[0].title,
        creator: res.playlist?.creator || mapped[0].artistName || "SoundCloud",
        coverUrl: plCover,
        source: "soundcloud",
        sourceUrl: res.playlist?.sourceUrl || cleanUrl,
      },
      tracks: mapped,
    };
  } catch {
    return null;
  }
}

export async function searchAppleDirect(query: string, limit = 24): Promise<Track[] | null> {
  const plugin = getYouTubeDirectNativePlugin();
  if (!plugin?.searchAppleDirect) return null;
  const cleanQ = query.trim();
  if (cleanQ.length < 2) return [];
  try {
    const res = await plugin.searchAppleDirect({ query: cleanQ, limit });
    if (!res?.ok || !Array.isArray(res.results)) return null;
    return res.results
      .filter((item) => Boolean(item?.title && item?.pageUrl))
      .map((item) => {
        const cleanId = item.id || `ext-apple-${Date.now()}`;
        const title = item.title.trim();
        const artist = (item.artistName || "Artist").trim();
        const pageUrl = item.pageUrl.trim();
        return {
          id: cleanId,
          title,
          titleFa: title,
          artistId: `ext-apple-${artist.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 32) || "apple"}`,
          artistName: artist,
          artistNameFa: artist,
          artistAvatarColor: "#FA243C",
          album: item.album || "Apple Music",
          albumFa: item.album || "اپل موزیک",
          genre: "Apple Music",
          mood: "Apple Music",
          durationSec: Math.max(1, Number(item.durationSec) || 180),
          audioUrl: `/api/stream/external?url=${encodeURIComponent(pageUrl)}&id=${encodeURIComponent(cleanId)}&title=${encodeURIComponent(title)}&artist=${encodeURIComponent(artist)}`,
          coverUrl: item.coverUrl || "",
          accentColor: "#FA243C",
          waveform: [0.35, 0.58, 0.72, 0.45, 0.8, 0.63, 0.48, 0.7, 0.54, 0.62],
          hasLyrics: false,
          lyricsSource: "none",
          playsCount: 0,
          likesCount: 0,
          repostsCount: 0,
          likedByMe: false,
          repostedByMe: false,
          uploadedBy: "apple",
          createdAt: item.releaseDate || new Date().toISOString(),
          releaseDate: item.releaseDate,
          isExplicit: Boolean(item.isExplicit),
          source: "apple",
          pageUrl,
          qualityLabel: "Apple Lossless AAC",
        };
      });
  } catch {
    return null;
  }
}

export async function searchDeezerDirect(query: string, limit = 24): Promise<Track[] | null> {
  const plugin = getYouTubeDirectNativePlugin();
  if (!plugin?.searchDeezerDirect) return null;
  const cleanQ = query.trim();
  if (cleanQ.length < 2) return [];
  try {
    const res = await plugin.searchDeezerDirect({ query: cleanQ, limit });
    if (!res?.ok || !Array.isArray(res.results)) return null;
    return res.results
      .filter((item) => Boolean(item?.title && item?.pageUrl))
      .map((item) => {
        const cleanId = item.id || `ext-deezer-${Date.now()}`;
        const title = item.title.trim();
        const artist = (item.artistName || "Artist").trim();
        const pageUrl = item.pageUrl.trim();
        return {
          id: cleanId,
          title,
          titleFa: title,
          artistId: `ext-deezer-${artist.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 32) || "deezer"}`,
          artistName: artist,
          artistNameFa: artist,
          artistAvatarColor: "#A238FF",
          album: item.album || "Deezer",
          albumFa: item.album || "دیزر",
          genre: "Deezer HiFi",
          mood: "Deezer",
          durationSec: Math.max(1, Number(item.durationSec) || 180),
          audioUrl: `/api/stream/external?url=${encodeURIComponent(pageUrl)}&id=${encodeURIComponent(cleanId)}&title=${encodeURIComponent(title)}&artist=${encodeURIComponent(artist)}`,
          coverUrl: item.coverUrl || "",
          accentColor: "#A238FF",
          waveform: [0.35, 0.58, 0.72, 0.45, 0.8, 0.63, 0.48, 0.7, 0.54, 0.62],
          hasLyrics: false,
          lyricsSource: "none",
          playsCount: 0,
          likesCount: 0,
          repostsCount: 0,
          likedByMe: false,
          repostedByMe: false,
          uploadedBy: "deezer",
          createdAt: new Date().toISOString(),
          isExplicit: Boolean(item.isExplicit),
          source: "deezer",
          pageUrl,
          qualityLabel: "Deezer HQ",
        };
      });
  } catch {
    return null;
  }
}

export async function searchDirectPortals(query: string, limit = 12): Promise<Track[] | null> {
  const plugin = getYouTubeDirectNativePlugin();
  if (!plugin?.searchDirectPortals) return null;
  const cleanQ = query.trim();
  if (cleanQ.length < 2) return [];
  try {
    const res = await plugin.searchDirectPortals({ query: cleanQ, limit });
    if (!res?.ok || !Array.isArray(res.results)) return null;
    return res.results
      .filter((item) => Boolean(item?.title && item?.pageUrl))
      .map((item) => {
        const cleanId = item.id || `ext-direct-${Date.now()}`;
        const title = item.title.trim();
        const artist = (item.artistName || "هنرمند").trim();
        const pageUrl = item.pageUrl.trim();
        const directMp3 = item.audioUrl && item.audioUrl.startsWith("http") ? item.audioUrl.trim() : "";
        return {
          id: cleanId,
          title,
          titleFa: title,
          artistId: `ext-direct-${artist.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 32) || "direct"}`,
          artistName: artist,
          artistNameFa: artist,
          artistAvatarColor: "#06B6D4",
          album: "Single",
          albumFa: "تک‌آهنگ",
          genre: "Direct MP3",
          mood: "Direct",
          durationSec: Math.max(1, Number(item.durationSec) || 180),
          audioUrl:
            directMp3 ||
            `/api/stream/external?url=${encodeURIComponent(pageUrl)}&id=${encodeURIComponent(cleanId)}&title=${encodeURIComponent(title)}&artist=${encodeURIComponent(artist)}`,
          coverUrl: item.coverUrl || "",
          accentColor: "#06B6D4",
          waveform: [0.35, 0.58, 0.72, 0.45, 0.8, 0.63, 0.48, 0.7, 0.54, 0.62],
          hasLyrics: false,
          lyricsSource: "none",
          playsCount: 0,
          likesCount: 0,
          repostsCount: 0,
          likedByMe: false,
          repostedByMe: false,
          uploadedBy: "direct",
          createdAt: new Date().toISOString(),
          source: "direct",
          pageUrl,
          qualityLabel: directMp3.includes("320") ? "MP3 320kbps" : "Direct MP3",
        };
      });
  } catch {
    return null;
  }
}

export async function resolveDirectPortalAudio(pageUrl: string): Promise<string | null> {
  const plugin = getYouTubeDirectNativePlugin();
  if (!plugin?.resolveDirectPortalAudio) return null;
  try {
    const res = await plugin.resolveDirectPortalAudio({ pageUrl });
    return res?.ok && res.audioUrl ? res.audioUrl : null;
  } catch {
    return null;
  }
}

export async function probeDirectStreamUrl(url: string, timeoutMs = 2800): Promise<boolean> {
  const cleanUrl = (url || "").trim();
  if (!/^https?:\/\//i.test(cleanUrl)) return false;
  const plugin = getYouTubeDirectNativePlugin();
  if (!plugin?.probeDirectUrl) return true;
  try {
    const res = await Promise.race([
      plugin.probeDirectUrl({ url: cleanUrl, timeoutMs }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs + 600)),
    ]);
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}

export async function searchMonochromeDirect(query: string, limit = 8): Promise<Track[] | null> {
  const plugin = getYouTubeDirectNativePlugin();
  if (!plugin?.searchMonochromeDirect) return null;
  const cleanQ = query.trim();
  if (cleanQ.length < 2) return [];
  try {
    const timeoutPromise = new Promise<null>((resolve) => {
      setTimeout(() => resolve(null), 5000);
    });
    const res = await Promise.race([
      plugin.searchMonochromeDirect({ query: cleanQ, limit }),
      timeoutPromise,
    ]);
    if (!res?.ok || !Array.isArray(res.results)) return null;
    return res.results
      .filter((item) => Boolean(item?.title && item?.audioUrl && /^https?:\/\//i.test(item.audioUrl)))
      .map((item) => {
        const cleanId = item.id || `ext-mono-${item.trackId || Date.now()}`;
        const title = item.title.trim();
        const artist = (item.artistName || "Artist").trim();
        const streamUrl = item.audioUrl.trim();
        return {
          id: cleanId,
          title,
          titleFa: title,
          artistId: `ext-mono-${artist.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 32) || "artist"}`,
          artistName: artist,
          artistNameFa: artist,
          artistAvatarColor: "#06B6D4",
          album: item.album || "Lossless Studio",
          albumFa: item.album || "کیفیت استودیویی",
          genre: "Lossless Studio",
          mood: "Lossless",
          durationSec: Math.max(1, Number(item.durationSec) || 180),
          audioUrl: streamUrl,
          coverUrl: item.coverUrl || "",
          accentColor: "#06B6D4",
          waveform: [0.35, 0.58, 0.72, 0.45, 0.8, 0.63, 0.48, 0.7, 0.54, 0.62],
          hasLyrics: false,
          lyricsSource: "none",
          playsCount: 0,
          likesCount: 0,
          repostsCount: 0,
          likedByMe: false,
          repostedByMe: false,
          uploadedBy: "direct",
          createdAt: new Date().toISOString(),
          isExplicit: Boolean(item.isExplicit),
          source: "direct" as const,
          pageUrl: item.pageUrl || streamUrl,
          qualityLabel: "Lossless FLAC",
        };
      });
  } catch {
    return null;
  }
}

export async function searchJioSaavnDirect(query: string, limit = 8): Promise<Track[] | null> {
  const plugin = getYouTubeDirectNativePlugin();
  if (!plugin?.searchJioSaavnDirect) return null;
  const cleanQ = query.trim();
  if (cleanQ.length < 2) return [];
  try {
    const timeoutPromise = new Promise<null>((resolve) => {
      setTimeout(() => resolve(null), 4200);
    });
    const res = await Promise.race([
      plugin.searchJioSaavnDirect({ query: cleanQ, limit }),
      timeoutPromise,
    ]);
    if (!res?.ok || !Array.isArray(res.results)) return null;
    return res.results
      .filter((item) => Boolean(item?.title && item?.audioUrl && /^https?:\/\//i.test(item.audioUrl)))
      .map((item) => {
        const cleanId = item.id || `ext-saavn-${item.trackId || Date.now()}`;
        const title = item.title.trim();
        const artist = (item.artistName || "Artist").trim();
        const streamUrl = item.audioUrl.trim();
        return {
          id: cleanId,
          title,
          titleFa: title,
          artistId: `ext-saavn-${artist.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 32) || "artist"}`,
          artistName: artist,
          artistNameFa: artist,
          artistAvatarColor: "#14B8A6",
          album: item.album || "Direct Studio",
          albumFa: item.album || "کیفیت استودیویی",
          genre: "Direct Studio",
          mood: "Studio",
          durationSec: Math.max(1, Number(item.durationSec) || 180),
          audioUrl: streamUrl,
          coverUrl: item.coverUrl || "",
          accentColor: "#14B8A6",
          waveform: [0.35, 0.58, 0.72, 0.45, 0.8, 0.63, 0.48, 0.7, 0.54, 0.62],
          hasLyrics: false,
          lyricsSource: "none",
          playsCount: 0,
          likesCount: 0,
          repostsCount: 0,
          likedByMe: false,
          repostedByMe: false,
          uploadedBy: "direct",
          createdAt: new Date().toISOString(),
          isExplicit: Boolean(item.isExplicit),
          source: "direct" as const,
          pageUrl: item.pageUrl || streamUrl,
          qualityLabel: item.quality || "AAC 320kbps",
        };
      });
  } catch {
    return null;
  }
}

export async function fetchTrackRadioDirect(seed: {
  title?: string;
  artist?: string;
  source?: string;
  trackId?: string;
  pageUrl?: string;
  youtubeId?: string;
  limit?: number;
}): Promise<{ inferredGenre: string; tracks: Track[] } | null> {
  const plugin = getYouTubeDirectNativePlugin();
  if (!plugin?.fetchTrackRadioDirect) return null;
  try {
    const timeoutPromise = new Promise<null>((resolve) => {
      setTimeout(() => resolve(null), 4200);
    });
    const res = await Promise.race([
      plugin.fetchTrackRadioDirect({
        title: (seed.title || "").trim(),
        artist: (seed.artist || "").trim(),
        source: (seed.source || "").trim(),
        trackId: (seed.trackId || "").trim(),
        pageUrl: (seed.pageUrl || "").trim(),
        youtubeId: (seed.youtubeId || "").trim(),
        limit: seed.limit ?? 20,
      }),
      timeoutPromise,
    ]);
    if (!res?.ok || !Array.isArray(res.tracks)) return null;
    const inferredGenre = (res.inferredGenre || "").trim();
    const tracks: Track[] = res.tracks
      .filter((item) => Boolean(item?.title && item?.id))
      .map((item) => {
        const srcRaw = (item.source || "").toLowerCase();
        const source: Track["source"] =
          srcRaw === "soundcloud"
            ? "soundcloud"
            : srcRaw === "deezer"
              ? "deezer"
              : "youtube";
        const artist = (item.artistName || "Artist").trim();
        const title = item.title.trim();
        const genre = (item.genre || "").trim();
        return {
          id: item.id,
          title,
          titleFa: title,
          artistId: `ext-${source}-${artist.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 32) || "artist"}`,
          artistName: artist,
          artistNameFa: artist,
          artistAvatarColor: source === "soundcloud" ? "#FF5500" : source === "deezer" ? "#A238FF" : "#FF0033",
          album: (
            item.album ||
            (source === "deezer"
              ? "Deezer Radio"
              : source === "soundcloud"
                ? "SoundCloud Related"
                : "YouTube Music Radio")
          ).trim(),
          albumFa: "رادیو هوشمند",
          genre,
          mood: genre || "",
          durationSec: Math.max(1, Number(item.durationSec) || 180),
          audioUrl: "",
          coverUrl: item.coverUrl || "",
          accentColor: source === "soundcloud" ? "#FF5500" : source === "deezer" ? "#A238FF" : "#FF0033",
          waveform: [0.35, 0.58, 0.72, 0.45, 0.8, 0.63, 0.48, 0.7, 0.54, 0.62],
          hasLyrics: false,
          lyricsSource: "none",
          playsCount: 0,
          likesCount: 0,
          repostsCount: 0,
          likedByMe: false,
          repostedByMe: false,
          uploadedBy: source,
          createdAt: new Date().toISOString(),
          source,
          pageUrl: item.pageUrl || (item.videoId ? `https://www.youtube.com/watch?v=${item.videoId}` : ""),
        };
      });
    return { inferredGenre, tracks };
  } catch {
    return null;
  }
}

export async function getYouTubeAuthStatus(): Promise<{ signedIn: boolean; botBlocked: boolean }> {
  const plugin = getYouTubeDirectNativePlugin();
  if (!plugin?.getYouTubeAuthStatus) {
    return { signedIn: false, botBlocked: false };
  }
  try {
    const res = await plugin.getYouTubeAuthStatus();
    return {
      signedIn: Boolean(res?.signedIn),
      botBlocked: Boolean(res?.botBlocked),
    };
  } catch {
    return { signedIn: false, botBlocked: false };
  }
}

export async function openYouTubeSignIn(): Promise<{ ok: boolean; signedIn: boolean }> {
  const plugin = getYouTubeDirectNativePlugin();
  if (!plugin?.openYouTubeSignIn) {
    return { ok: false, signedIn: false };
  }
  try {
    const res = await plugin.openYouTubeSignIn();
    return {
      ok: Boolean(res?.ok),
      signedIn: Boolean(res?.signedIn),
    };
  } catch {
    return { ok: false, signedIn: false };
  }
}

export async function clearYouTubeSignIn(): Promise<boolean> {
  const plugin = getYouTubeDirectNativePlugin();
  if (!plugin?.clearYouTubeSignIn) return false;
  try {
    const res = await plugin.clearYouTubeSignIn();
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}

const YT_CANVAS_ID_RE =
  /(?:ext-(?:youtube|yt)-|youtu\.be\/|youtube\.com\/(?:watch\?v=|embed\/|shorts\/|live\/)|[?&]v=)([a-zA-Z0-9_-]{11})/;
const YT_CANVAS_EXPLICIT_MV_RE =
  /\b(?:official\s+(?:music\s+)?video|music\s+video|m\/v|mv|clip\s+officiel|video\s+oficial|video\s+ufficiale|resmi\s+klip)\b|موزیک\s*ویدیو|ویدیو\s*رسمی|کلیپ\s*رسمی/i;
const YT_CANVAS_STATIC_AUDIO_RE =
  /\b(?:official\s+audio|audio\s+only|only\s+audio|lyric(?:s)?\s+video|visualizer|full\s+album|playlist)\b|فقط\s*صوتی|لیریک\s*ویدیو|تکست\s*ویدیو/i;

const ytCanvasCache = new Map<string, { found: boolean; url?: string; cachedAt: number }>();
const ytCanvasInFlight = new Map<string, Promise<{ found: boolean; url?: string }>>();
const YT_CANVAS_CACHE_TTL_HIT_MS = 30 * 60 * 1000;
const YT_CANVAS_CACHE_TTL_MISS_MS = 5 * 60 * 1000;

export function invalidateYouTubeVideoCanvasCache(videoId?: string): void {
  if (!videoId) {
    ytCanvasCache.clear();
    ytCanvasInFlight.clear();
    return;
  }
  const clean = videoId.trim();
  const keys = [clean, `${clean}|q:low`, `${clean}|q:balanced`, `${clean}|q:high`];
  for (const key of keys) {
    ytCanvasCache.delete(key);
    ytCanvasInFlight.delete(key);
  }
}

if (typeof window !== "undefined") {
  window.addEventListener(MOTION_ARTWORK_QUALITY_CHANGED_EVENT, () => {
    invalidateYouTubeVideoCanvasCache();
    void getYouTubeDirectNativePlugin()?.clearCanvasNegativeCache?.().catch(() => {});
  });
}

export function extractYouTubeVideoIdForCanvas(track: {
  id?: string;
  pageUrl?: string;
  audioUrl?: string;
} | null | undefined): string | null {
  if (!track) return null;
  for (const raw of [track.id, track.pageUrl, track.audioUrl]) {
    if (!raw) continue;
    const m = YT_CANVAS_ID_RE.exec(raw);
    if (m?.[1]) return m[1];
  }
  return null;
}

export function isLikelyYouTubeMusicVideo(track: {
  title?: string;
  artistName?: string;
  source?: string;
  id?: string;
  pageUrl?: string;
  audioUrl?: string;
} | null | undefined): boolean {
  if (!track) return false;
  if (!extractYouTubeVideoIdForCanvas(track)) return false;
  const title = (track.title || "").trim();
  const artist = (track.artistName || "").trim();
  const explicitMv = YT_CANVAS_EXPLICIT_MV_RE.test(title);
  if (!explicitMv && /-\s*topic$/i.test(artist)) return false;
  if (!explicitMv && YT_CANVAS_STATIC_AUDIO_RE.test(title)) return false;
  return true;
}

export function canLookupCrossSourceYouTubeCanvas(track: {
  title?: string;
  artistName?: string;
} | null | undefined): boolean {
  if (!track) return false;
  const title = (track.title || "").trim();
  const artist = (track.artistName || "").trim();
  if (!title || !artist) return false;
  if (/-\s*topic$/i.test(artist)) return false;
  if (YT_CANVAS_STATIC_AUDIO_RE.test(title)) return false;
  if (/\b(?:reaction|podcast|interview|review|karaoke|instrumental)\b|ری\s*اکشن|پادکست|مصاحبه/i.test(title)) {
    return false;
  }
  return true;
}

export async function resolveYouTubeVideoCanvas(options: {
  videoId?: string;
  title?: string;
  artist?: string;
  durationSec?: number;
  quality?: MotionArtworkQuality;
  forceRefresh?: boolean;
  cacheOnly?: boolean;
}): Promise<{ found: boolean; url?: string }> {
  const cleanId = (options.videoId || "").trim();
  const hasDirectId = /^[a-zA-Z0-9_-]{11}$/.test(cleanId);
  const cleanTitle = (options.title || "").trim();
  const cleanArtist = (options.artist || "").trim();
  if (!hasDirectId && (!cleanTitle || !cleanArtist)) {
    return { found: false };
  }
  const quality = options.quality
    ? normalizeMotionArtworkQuality(options.quality)
    : getMotionArtworkQuality();
  const baseKey = hasDirectId
    ? cleanId
    : `q:${cleanArtist.toLowerCase()}|${cleanTitle.toLowerCase()}`;
  const cacheKey = `${baseKey}|q:${quality}`;
  const forceRefresh = Boolean(options.forceRefresh);
  const cacheOnly = Boolean(options.cacheOnly);
  if (forceRefresh) {
    ytCanvasCache.delete(cacheKey);
  } else {
    const cached = ytCanvasCache.get(cacheKey);
    if (cached) {
      if (cached.found && Date.now() - cached.cachedAt < YT_CANVAS_CACHE_TTL_HIT_MS) {
        return { found: true, url: cached.url };
      }
      if (!cacheOnly && !cached.found && Date.now() - cached.cachedAt < YT_CANVAS_CACHE_TTL_MISS_MS) {
        return { found: false };
      }
      if (Date.now() - cached.cachedAt >= (cached.found ? YT_CANVAS_CACHE_TTL_HIT_MS : YT_CANVAS_CACHE_TTL_MISS_MS)) {
        ytCanvasCache.delete(cacheKey);
      }
    }
    if (!cacheOnly) {
      const existing = ytCanvasInFlight.get(cacheKey);
      if (existing) {
        return existing;
      }
    }
  }
  const plugin = getYouTubeDirectNativePlugin();
  if (!plugin?.resolveVideoCanvas) {
    return { found: false };
  }
  const timeoutMs = cacheOnly ? 3000 : 30000;
  const promise = (async (): Promise<{ found: boolean; url?: string }> => {
    try {
      const res = await Promise.race([
        plugin.resolveVideoCanvas!({
          videoId: hasDirectId ? cleanId : "",
          title: cleanTitle,
          artist: cleanArtist,
          durationSec:
            typeof options.durationSec === "number" && options.durationSec > 0
              ? Math.round(options.durationSec)
              : 0,
          quality,
          forceRefresh,
          cacheOnly,
        }),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
      ]);
      if (res?.ok && res?.found && res?.url) {
        if (ytCanvasCache.size >= 32) {
          const oldest = ytCanvasCache.keys().next().value;
          if (oldest) ytCanvasCache.delete(oldest);
        }
        ytCanvasCache.set(cacheKey, { found: true, url: res.url, cachedAt: Date.now() });
        return { found: true, url: res.url };
      }
      // Only cache explicit non-MV misses; never poison timeouts, cacheOnly checks, or transient failures.
      if (!cacheOnly && res?.ok && res?.found === false && !res?.transient && !res?.cacheMiss) {
        ytCanvasCache.set(cacheKey, { found: false, cachedAt: Date.now() });
      }
      return { found: false };
    } catch {
      return { found: false };
    }
  })();
  if (!forceRefresh && !cacheOnly) {
    ytCanvasInFlight.set(cacheKey, promise);
    void promise.finally(() => {
      if (ytCanvasInFlight.get(cacheKey) === promise) {
        ytCanvasInFlight.delete(cacheKey);
      }
    });
  }
  return promise;
}

export async function searchPlaylistsDirect(
  query: string,
  source: "all" | "youtube" | "soundcloud" | "spotify" | "deezer" | "apple" = "all",
  limit = 18,
): Promise<ExternalPlaylistSearchItem[] | null> {
  const cleanQ = (query || "").trim();
  if (cleanQ.length < 2) return [];
  const plugin = getYouTubeDirectNativePlugin();
  if (!plugin?.searchPlaylistsDirect) return null;
  try {
    const res = await Promise.race([
      plugin.searchPlaylistsDirect({ query: cleanQ, source, limit }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 9000)),
    ]);
    if (!res || !Array.isArray(res.results)) return null;
    return res.results.filter((p): p is ExternalPlaylistSearchItem => Boolean(p && p.id && p.title && p.pageUrl));
  } catch {
    return null;
  }
}

export async function resolveYouTubePlaylistDirect(
  playlistId: string,
): Promise<{
  playlist: {
    id: string;
    title: string;
    creator: string;
    coverUrl: string;
    source: "youtube";
    sourceUrl: string;
  };
  tracks: YouTubeDirectSearchItem[];
} | null> {
  const cleanId = (playlistId || "").trim();
  if (!cleanId) return null;
  const plugin = getYouTubeDirectNativePlugin();
  if (!plugin?.resolveYouTubePlaylistDirect) return null;
  try {
    const res = await Promise.race([
      plugin.resolveYouTubePlaylistDirect({ playlistId: cleanId }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 15000)),
    ]);
    if (!res?.ok || !Array.isArray(res.tracks) || res.tracks.length === 0) return null;
    return {
      playlist: {
        id: res.playlist?.id || `ext-pl-youtube-${cleanId}`,
        title: res.playlist?.title || "YouTube Playlist",
        creator: res.playlist?.creator || "YouTube",
        coverUrl: res.playlist?.coverUrl || res.tracks[0]?.coverUrl || "",
        source: "youtube",
        sourceUrl: res.playlist?.sourceUrl || `https://www.youtube.com/playlist?list=${encodeURIComponent(cleanId)}`,
      },
      tracks: res.tracks,
    };
  } catch {
    return null;
  }
}
