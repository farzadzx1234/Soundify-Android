import type {
  AdminStats,
  AdminUser,
  AdminUserDetails,
  Artist,
  AuthResponse,
  BootstrapSyncData,
  ChangePasswordPayload,
  DeltaSyncResponse,
  DeviceInfo,
  EncryptedEnvelope,
  ExternalMusicSource,
  ExternalPlaylistResponse,
  ExternalTrackCandidate,
  LibraryLikesBatchPayload,
  LibraryLikesBatchResponse,
  LyricLine,
  LyricsSourceCandidate,
  MobileDeviceRegistrationPayload,
  MobileHealthDiagnostic,
  MobileStatus,
  OfflineLicense,
  OfflineLicenseResponse,
  OfflineLicenseVerifyResponse,
  PlaybackStateSync,
  Playlist,
  PlaylistCreatePayload,
  PlaylistTracksReorderPayload,
  PlaylistUpdatePayload,
  TokenRefreshResponse,
  Track,
  TrackComment,
  User,
  UserProfileUpdatePayload,
  UserSyncData,
} from "./types";
import {
  checkBackendHealth,
  checkDeepBackendHealth,
  getBackendUrl,
  getPlaylistDetailHref,
  getTrackDetailHref,
  getTrackShareUrl,
  resolveApiUrl,
  resolveMediaUrl,
  resolveMobileV1Url,
  setBackendUrl,
  setMediaAuthToken,
  setServerConnectivityStatus,
  MOBILE_V1_PREFIX,
} from "./mobileBackend";
import {
  APP_VERSION,
  MIN_SERVER_SUPPORTED_VERSION,
  triggerAppUpdateRequired,
} from "./appVersion";
import {
  hasMismatchedVersionQualifier,
  hasUnofficialMirrorNoise,
  isMatchingExternalFallback,
} from "./externalFallbackMatcher";
import { reportNetworkFailure, reportNetworkSuccess } from "./networkResilience";
import {
  FALLBACK_ARTISTS,
  FALLBACK_PLAYLISTS,
  FALLBACK_TRACKS,
  getFallbackLyrics,
} from "./fallbackSeedData";
import { secureStorage } from "./secureStorage";
import { parseLrc } from "./lrc";
import { filterSensitiveTracks, isSearchQuerySensitive } from "./contentFilter";
import {
  calculateTitleSimilarity,
  extractCleanTitleAndArtist,
  fetchMultiSourceLyricsDirectly,
  searchAllLyricsSourcesDirectly,
  translateLyricsDirectly,
} from "./lyricsCleaner";
import {
  encryptPayload,
  decryptPayload,
  getActiveSession,
  performClientHandshake,
} from "./mobileCrypto";
import { getCachedUserSync, queueOfflineLike } from "./mobileSync";
import { isNativeAudioAvailable } from "./nativeAudioBridge";
import { detectExternalMediaLink } from "./externalPlaylist";
import { resolveExternalLinkNative, resolveTrackCoversBatch } from "./motionArtwork";
import { restoreHistoryMetadata } from "./listeningPersonalization";
import { CapacitorHttp } from "@capacitor/core";
import {
  clearGlobalAccessCache,
  hasPersistedGlobalAccess,
  isYouTubeDirectAvailable,
  normalizeYouTubeDirectItemToTrack,
  prefetchExternalStreamDirect,
  resolveSoundCloudLinkDirect,
  resolveYouTubePlaylistDirect,
  resolveYouTubeStreamDirect,
  searchAppleDirect,
  searchDeezerDirect,
  searchDirectPortals,
  searchJioSaavnDirect,
  searchMonochromeDirect,
  searchPlaylistsDirect,
  searchSoundCloudDirect,
  searchYouTubeDirect,
  verifyGlobalSearchAccessFromServer,
  type ExternalPlaylistSearchItem,
} from "./youtubeDirect";
import { getDataSaverEnabled } from "./dataSaver";

export class ApiError extends Error {
  status: number;
  code?: string;
  data?: unknown;

  constructor(message: string, status: number, code?: string, data?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

export {
  checkBackendHealth,
  checkDeepBackendHealth,
  getBackendUrl,
  getPlaylistDetailHref,
  getTrackDetailHref,
  getTrackShareUrl,
  resolveApiUrl,
  resolveMediaUrl,
  resolveMobileV1Url,
  setBackendUrl,
  MOBILE_V1_PREFIX,
};

/**
 * Client-side YouTube ID extractor supporting URLs, queries, and prefixed IDs.
 */
export function extractYouTubeIdClient(input: string): string | null {
  if (!input || typeof input !== "string") return null;
  let str = input.trim();
  if (!str) return null;

  try {
    if (str.includes("%")) {
      str = decodeURIComponent(str);
      if (str.includes("%")) str = decodeURIComponent(str);
    }
  } catch {}

  const vParamMatch = str.match(/[?&]v=([a-zA-Z0-9_-]{11})(?:[&?]|$)/);
  if (vParamMatch) return vParamMatch[1];

  const watchMatch = str.match(/(?:youtube\.com\/(?:watch\?v=|embed\/|v\/|shorts\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})(?:[&?.\/]|$)/i);
  if (watchMatch) return watchMatch[1];

  const viMatch = str.match(/\/(?:vi|vi_webp)\/([a-zA-Z0-9_-]{11})(?:[\/?.]|$)/i);
  if (viMatch) return viMatch[1];

  const extMatch = str.match(/(?:^|[?&=/])(?:ext[-_])?(?:youtube[-_]|yt[-_]|spotify[-_])+([a-zA-Z0-9_-]{11})(?:[&?.\/]|$)/i);
  if (extMatch) return extMatch[1];

  // Check embedded url parameter e.g. /api/stream/external?url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3D...
  const urlParamMatch = str.match(/[?&]url=([^&]+)/i);
  if (urlParamMatch) {
    let extracted = urlParamMatch[1];
    try {
      extracted = decodeURIComponent(extracted);
    } catch {}
    if (extracted && extracted !== str) {
      const nestedId = extractYouTubeIdClient(extracted);
      if (nestedId) return nestedId;
    }
  }

  // Check embedded id parameter e.g. /api/stream/external?id=ext-youtube-...
  const idParamMatch = str.match(/[?&]id=([^&]+)/i);
  if (idParamMatch) {
    let extracted = idParamMatch[1];
    try {
      extracted = decodeURIComponent(extracted);
    } catch {}
    if (extracted && extracted !== str) {
      const nestedId = extractYouTubeIdClient(extracted);
      if (nestedId) return nestedId;
    }
  }

  if (/^[a-zA-Z0-9_-]{11}$/.test(str)) {
    return str;
  }

  return null;
}

/**
 * Checks whether a track object or ID string represents an external media resource
 * (YouTube, SoundCloud, Spotify, or proxy stream URL).
 */
export function isServerHostedTrack(track: Track | null | undefined): boolean {
  if (!track || typeof track !== "object") return false;
  const id = typeof track.id === "string" ? track.id.trim() : "";
  if (!id || id.startsWith("ext-")) return false;
  const audioUrl = typeof track.audioUrl === "string" ? track.audioUrl.trim() : "";
  if (!audioUrl) return false;
  if (
    audioUrl.includes("/api/stream/external") ||
    audioUrl.includes("/api/external/stream") ||
    audioUrl.includes("googlevideo.com") ||
    audioUrl.includes("sndcdn.com") ||
    audioUrl.includes("spotifycdn.com")
  ) {
    return false;
  }
  return /\/api\/(?:mobile\/v1\/)?tracks\/[^/]+\/stream(?:\?|$)/i.test(audioUrl);
}

export function isExternalTrack(trackOrId: Track | string | null | undefined): boolean {
  if (!trackOrId) return false;
  if (typeof trackOrId === "object") {
    const t = trackOrId;
    if (isServerHostedTrack(t)) {
      return false;
    }
    if (
      t.source === "youtube" ||
      t.source === "soundcloud" ||
      t.source === "spotify" ||
      t.source === "apple" ||
      t.source === "deezer" ||
      t.source === "direct" ||
      t.source === "external"
    ) {
      return true;
    }
    if (
      typeof t.audioUrl === "string" &&
      (t.audioUrl.includes("/api/stream/external") ||
        t.audioUrl.includes("/api/external/stream") ||
        t.audioUrl.includes("googlevideo.com") ||
        t.audioUrl.includes("sndcdn.com") ||
        t.audioUrl.includes("spotifycdn.com"))
    ) {
      return true;
    }
    return isExternalTrack(t.id) || (Boolean(t.pageUrl) && isExternalTrack(t.pageUrl));
  }

  const str = trackOrId.trim();
  if (!str) return false;

  if (
    str.startsWith("ext-") ||
    str.startsWith("youtube-") ||
    str.startsWith("soundcloud-") ||
    str.startsWith("spotify-") ||
    str.startsWith("apple-") ||
    str.startsWith("deezer-") ||
    str.startsWith("direct-") ||
    str.startsWith("yt-") ||
    str.startsWith("sc-")
  ) {
    return true;
  }

  if (/^[a-zA-Z0-9_-]{11}$/.test(str)) {
    return true;
  }

  if (
    str.includes("/api/stream/external") ||
    str.includes("/api/external/stream") ||
    str.includes("watch?v=") ||
    str.includes("youtu.be/") ||
    str.includes("soundcloud.com") ||
    str.includes("open.spotify.com") ||
    str.includes("spotify:track:") ||
    /(?:youtube\.com|youtu\.be|soundcloud\.com|spotify\.com|spotify:|music\.apple\.com|deezer\.com)/i.test(str)
  ) {
    return true;
  }

  return false;
}

/**
 * Extracts the canonical original external media / page URL from any raw URL or track ID.
 * Unpacks proxy URLs (/api/stream/external?url=...) and canonicalizes YouTube / SoundCloud / Spotify.
 */
export function extractCanonicalExternalUrl(inputUrl?: string | null, trackId?: string | null): string {
  const ytId = extractYouTubeIdClient(inputUrl || "") || extractYouTubeIdClient(trackId || "");
  if (ytId) {
    return `https://www.youtube.com/watch?v=${ytId}`;
  }
  if (!inputUrl && !trackId) return "";

  let candidate = (inputUrl || "").trim();
  if (!candidate && trackId) {
    candidate = trackId.trim();
  }

  // Check if candidate contains an embedded url= parameter (e.g. /api/stream/external?url=...)
  const urlParamMatch = candidate.match(/[?&]url=([^&]+)/i);
  if (urlParamMatch) {
    let extracted = urlParamMatch[1];
    try {
      extracted = decodeURIComponent(extracted);
    } catch {}
    const nestedYt = extractYouTubeIdClient(extracted);
    if (nestedYt) return `https://www.youtube.com/watch?v=${nestedYt}`;
    if (extracted.startsWith("http://") || extracted.startsWith("https://")) {
      return extracted;
    }
  }

  // SoundCloud canonicalization: support numeric track IDs (api.soundcloud.com/tracks/...) and slugs
  if (
    candidate.includes("soundcloud") ||
    candidate.startsWith("ext-sc-") ||
    candidate.startsWith("sc-") ||
    (trackId && (trackId.includes("soundcloud") || trackId.startsWith("ext-sc-") || trackId.startsWith("sc-")))
  ) {
    const rawTarget = candidate || trackId || "";
    if (rawTarget.startsWith("http://") || rawTarget.startsWith("https://")) {
      return rawTarget;
    }
    const slug = rawTarget.replace(/^(?:ext-)?(?:soundcloud|sc)-/, "").trim();
    if (slug) {
      if (/^\d+$/.test(slug)) {
        return `https://api.soundcloud.com/tracks/${slug}`;
      }
      return `https://soundcloud.com/${slug}`;
    }
  }

  // Spotify canonicalization: support open.spotify.com and track IDs
  if (
    candidate.includes("spotify") ||
    (trackId && trackId.includes("spotify"))
  ) {
    const rawTarget = candidate || trackId || "";
    const spotifyUrlMatch = rawTarget.match(/https?:\/\/open\.spotify\.com\/track\/([a-zA-Z0-9]+)/i);
    if (spotifyUrlMatch) {
      return `https://open.spotify.com/track/${spotifyUrlMatch[1]}`;
    }
    const spotifyUriMatch = rawTarget.match(/spotify:track:([a-zA-Z0-9]+)/i);
    if (spotifyUriMatch) {
      return `https://open.spotify.com/track/${spotifyUriMatch[1]}`;
    }
    const slug = rawTarget.replace(/^(?:ext-)?spotify-/, "").trim();
    if (slug && /^[a-zA-Z0-9]{16,32}$/.test(slug)) {
      return `https://open.spotify.com/track/${slug}`;
    }
  }

  if (candidate.startsWith("http://") || candidate.startsWith("https://")) {
    return candidate;
  }

  return candidate;
}

/**
 * In-memory cache for recent external tracks discovered via search or playback.
 */
export const externalTracksCache = new Map<string, Track>();
const streamResolutionCache = new Map<string, { track: Track; resolvedAt: number }>();
const inFlightSpotifyResolutions = new Map<string, Promise<Track>>();
const STREAM_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour

/**
 * Generates synthetic smooth waveform bars for external tracks when missing.
 */
export function generateExternalWaveform(seed: string): number[] {
  const bars: number[] = [];
  let h = 0.5;
  for (let i = 0; i < 64; i++) {
    const charCode = seed.charCodeAt(i % seed.length) || 42;
    const delta = ((charCode * 17 + i * 31) % 100) / 100 - 0.5;
    h = Math.max(0.15, Math.min(0.95, h + delta * 0.4));
    bars.push(Math.round(h * 100) / 100);
  }
  return bars;
}

/**
 * Synthesizes a valid, fully formed external Track object from an external ID.
 */
const ANDROID_EXT_META: Record<
  "youtube" | "soundcloud" | "spotify" | "apple" | "deezer" | "direct",
  { accent: string; title: string; artist: string; fallbackCover: string }
> = {
  youtube: {
    accent: "#EF4444",
    title: "YouTube Music",
    artist: "YouTube",
    fallbackCover: "https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=500&auto=format&fit=crop&q=80",
  },
  soundcloud: {
    accent: "#F97316",
    title: "SoundCloud Track",
    artist: "SoundCloud",
    fallbackCover: "https://images.unsplash.com/photo-1470225620780-dba8ba36b745?w=500&auto=format&fit=crop&q=80",
  },
  spotify: {
    accent: "#1DB954",
    title: "Spotify Stream",
    artist: "Spotify",
    fallbackCover: "https://images.unsplash.com/photo-1514525253161-7a46d19cd819?w=500&auto=format&fit=crop&q=80",
  },
  apple: {
    accent: "#FA243C",
    title: "Apple Music Track",
    artist: "Apple Music",
    fallbackCover: "https://images.unsplash.com/photo-1514525253161-7a46d19cd819?w=500&auto=format&fit=crop&q=80",
  },
  deezer: {
    accent: "#A238FF",
    title: "Deezer Track",
    artist: "Deezer",
    fallbackCover: "https://images.unsplash.com/photo-1470225620780-dba8ba36b745?w=500&auto=format&fit=crop&q=80",
  },
  direct: {
    accent: "#06B6D4",
    title: "Direct MP3 Track",
    artist: "Direct MP3",
    fallbackCover: "https://images.unsplash.com/photo-1470225620780-dba8ba36b745?w=500&auto=format&fit=crop&q=80",
  },
};

export function synthesizeExternalTrack(id: string, partial?: Partial<Track>): Track {
  const cleanId = id.trim();
  const explicitSrc = partial?.source as keyof typeof ANDROID_EXT_META | undefined;
  let source: keyof typeof ANDROID_EXT_META = explicitSrc && ANDROID_EXT_META[explicitSrc] ? explicitSrc : "youtube";
  if (!explicitSrc || !ANDROID_EXT_META[explicitSrc]) {
    if (cleanId.includes("soundcloud") || cleanId.startsWith("ext-sc-") || cleanId.startsWith("sc-")) {
      source = "soundcloud";
    } else if (cleanId.includes("apple")) {
      source = "apple";
    } else if (cleanId.includes("deezer")) {
      source = "deezer";
    } else if (cleanId.includes("direct")) {
      source = "direct";
    } else if (cleanId.includes("spotify")) {
      source = "spotify";
    }
  }

  const ytId = extractYouTubeIdClient(cleanId) || extractYouTubeIdClient(partial?.pageUrl || "") || extractYouTubeIdClient(partial?.audioUrl || "");
  const canonical = ytId
    ? `https://www.youtube.com/watch?v=${ytId}`
    : extractCanonicalExternalUrl(partial?.pageUrl || partial?.audioUrl, id);

  const meta = ANDROID_EXT_META[source];
  const accentColor = meta.accent;
  const defaultTitle = meta.title;
  const defaultArtist = meta.artist;

  const directCover = ytId ? `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg` : "";
  const coverUrl = directCover
    ? `/api/stream/external-cover?url=${encodeURIComponent(directCover)}&id=${encodeURIComponent(cleanId)}`
    : partial?.coverUrl || meta.fallbackCover;

  const rawTitle = partial?.title || defaultTitle;
  const rawArtist = partial?.artistName || defaultArtist;

  const audioUrl =
    partial?.audioUrl && !partial.audioUrl.includes("fallback-preview.mp3")
      ? partial.audioUrl
      : `/api/stream/external?url=${encodeURIComponent(canonical || cleanId)}&id=${encodeURIComponent(cleanId)}&title=${encodeURIComponent(rawTitle)}&artist=${encodeURIComponent(rawArtist)}&fastStart=true&appVersion=${APP_VERSION}`;

  const existingCached = externalTracksCache.get(cleanId);
  const genericProviderTitles = new Set([
    "spotify stream",
    "spotify track",
    "youtube music",
    "youtube stream",
    "youtube audio",
    "soundcloud track",
    "soundcloud stream",
    "external track",
  ]);
  const isGenericTitleVal = (val?: string | null) => {
    const s = (val || "").trim().toLowerCase();
    return !s || genericProviderTitles.has(s);
  };
  const existingHasRealTitle = Boolean(existingCached?.title && !isGenericTitleVal(existingCached.title));
  const partialHasRealTitle = Boolean(partial?.title && !isGenericTitleVal(partial.title));
  const resolvedTitle = partialHasRealTitle
    ? partial!.title!.trim()
    : existingHasRealTitle
      ? existingCached!.title
      : defaultTitle;
  const resolvedTitleFa =
    partial?.titleFa && !isGenericTitleVal(partial.titleFa)
      ? partial.titleFa.trim()
      : existingCached?.titleFa && !isGenericTitleVal(existingCached.titleFa)
        ? existingCached.titleFa
        : resolvedTitle;
  const resolvedArtist =
    partial?.artistName && partial.artistName !== "Spotify" && partial.artistName !== "YouTube"
      ? partial.artistName
      : existingCached?.artistName || defaultArtist;
  const resolvedArtistFa =
    partial?.artistNameFa && partial.artistNameFa !== "اسپاتیفای"
      ? partial.artistNameFa
      : existingCached?.artistNameFa || resolvedArtist;
  const resolvedCover =
    partial?.coverUrl && !partial.coverUrl.includes("unsplash")
      ? partial.coverUrl
      : existingCached?.coverUrl || coverUrl;

  const restPartial: Partial<Track> = partial ? { ...partial } : {};
  delete restPartial.title;
  delete restPartial.titleFa;
  delete restPartial.artistName;
  delete restPartial.artistNameFa;
  delete restPartial.coverUrl;
  delete restPartial.audioUrl;
  delete restPartial.genre;
  delete restPartial.qualityLabel;

  const track: Track = {
    id: cleanId,
    artistId: existingCached?.artistId || `ext-artist-${source}`,
    artistAvatarColor: accentColor,
    album: existingCached?.album || (source === "youtube" ? "YouTube Audio" : source === "soundcloud" ? "SoundCloud" : "Spotify"),
    albumFa: existingCached?.albumFa || (source === "youtube" ? "صوتی یوتیوب" : source === "soundcloud" ? "ساندکلود" : "اسپاتیفای"),
    mood: existingCached?.mood || "Energetic",
    durationSec: partial?.durationSec && partial.durationSec > 0 ? Math.round(partial.durationSec) : (existingCached?.durationSec || 0),
    accentColor,
    waveform: generateExternalWaveform(cleanId + resolvedTitle),
    hasLyrics: existingCached?.hasLyrics ?? false,
    lyricsSource: existingCached?.lyricsSource ?? "none",
    lyricsOffsetMs: existingCached?.lyricsOffsetMs ?? 0,
    playsCount: existingCached?.playsCount ?? 0,
    likesCount: existingCached?.likesCount ?? 0,
    repostsCount: existingCached?.repostsCount ?? 0,
    likedByMe: existingCached?.likedByMe ?? false,
    repostedByMe: existingCached?.repostedByMe ?? false,
    uploadedBy: existingCached?.uploadedBy ?? null,
    createdAt: existingCached?.createdAt ?? new Date().toISOString(),
    source,
    pageUrl: partial?.pageUrl || existingCached?.pageUrl || canonical || undefined,
    ...restPartial,
    title: resolvedTitle,
    titleFa: resolvedTitleFa,
    artistName: resolvedArtist,
    artistNameFa: resolvedArtistFa,
    audioUrl: resolveMediaUrl(audioUrl),
    coverUrl: resolveMediaUrl(resolvedCover),
    genre: partial?.genre || existingCached?.genre || (source === "youtube" ? "YouTube Stream" : source === "soundcloud" ? "SoundCloud Stream" : source === "deezer" ? "Deezer" : "Spotify"),
    qualityLabel: source === "youtube" ? "YouTube High" : source === "soundcloud" ? "SoundCloud HQ" : source === "deezer" ? "Deezer" : "Spotify High",
  };

  if (partialHasRealTitle || !existingHasRealTitle) {
    externalTracksCache.set(cleanId, track);
  }
  return track;
}

/**
 * Evicts a cached Spotify/Apple match entry so retries resolve a fresh mirror candidate.
 */
export function invalidateSpotifyStreamCache(trackId: string | null | undefined): void {
  if (!trackId) return;
  streamResolutionCache.delete(trackId);
}

/**
 * Resolves a Spotify track to a playable stream by mapping title & artist to a matching YouTube stream.
 * If the track metadata is synthetic or generic, queries Spotify oEmbed to discover real track name and artwork.
 */
export async function resolveSpotifyTrackStream(track: Track): Promise<Track> {
  if (track.source !== "spotify" && track.source !== "apple" && track.source !== "deezer") return track;

  // Check in-memory stream resolution cache
  const cachedStream = streamResolutionCache.get(track.id);
  if (cachedStream && Date.now() - cachedStream.resolvedAt < STREAM_CACHE_TTL_MS) {
    return cachedStream.track;
  }

  const existingPromise = inFlightSpotifyResolutions.get(track.id);
  if (existingPromise) {
    return existingPromise;
  }

  const pending = (async () => {
    const first = await resolveSpotifyTrackStreamInternal(track);
    if (streamResolutionCache.has(track.id)) return first;
    // Random Deezer/Apple/Spotify misses are usually a bad search phrase (feat., brackets, multi-artist names)
    // or a flaky source. Retry with progressively simpler queries before giving up.
    for (const alt of buildAlternateResolveQueries(track)) {
      try {
        const retried = await resolveSpotifyTrackStreamInternal(track, alt);
        if (streamResolutionCache.has(track.id)) return retried;
      } catch {}
    }
    return first;
  })().finally(() => {
    if (inFlightSpotifyResolutions.get(track.id) === pending) {
      inFlightSpotifyResolutions.delete(track.id);
    }
  });
  inFlightSpotifyResolutions.set(track.id, pending);
  return pending;
}

function buildAlternateResolveQueries(track: Track): string[] {
  const rawTitle = (track.title || "").trim();
  if (!rawTitle) return [];
  const cleanTitle = rawTitle
    .replace(/[\(\[][^\)\]]*[\)\]]/g, " ")
    .replace(/\s[-–—]\s*(?:remaster(?:ed)?(?:\s*\d{4})?|live|version|radio edit|single version|mono|stereo|bonus track).*$/i, " ")
    .replace(/\b(?:feat\.?|ft\.?|featuring)\b.*$/i, " ")
    .replace(/\s+/g, " ")
    .trim();
  const firstArtist = (track.artistName || "")
    .split(/\s*(?:,|&|\band\b|feat\.?|ft\.?|x|×)\s*/i)[0]
    .trim();
  const baseTitle = cleanTitle || rawTitle;
  const candidates = [
    firstArtist ? `${firstArtist} ${baseTitle}` : "",
    `${baseTitle} ${firstArtist} official audio`.trim(),
    baseTitle,
  ];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const q of candidates) {
    const key = q.toLowerCase().replace(/\s+/g, " ").trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(q.replace(/\s+/g, " ").trim());
  }
  return out.slice(0, 3);
}

async function resolveSpotifyTrackStreamInternal(track: Track, queryOverride?: string): Promise<Track> {
  if (track.source !== "spotify" && track.source !== "apple" && track.source !== "deezer") return track;

  // Check in-memory stream resolution cache
  const cachedStream = streamResolutionCache.get(track.id);
  if (cachedStream && Date.now() - cachedStream.resolvedAt < STREAM_CACHE_TTL_MS) {
    return cachedStream.track;
  }

  // If already mapped to a verified YouTube video ID
  const mappedYtId = extractYouTubeIdClient(track.pageUrl || track.audioUrl || track.id);
  if (mappedYtId && track.audioUrl && track.audioUrl.includes("/api/stream/external")) {
    streamResolutionCache.set(track.id, { track, resolvedAt: Date.now() });
    return track;
  }

  let effectiveTitle = track.title;
  let effectiveArtist = track.artistName;
  let effectiveCover = track.coverUrl;

  const isInitiallyGenericTitle =
    !effectiveTitle ||
    effectiveTitle === "External Track" ||
    effectiveTitle === "Spotify Stream" ||
    effectiveTitle === "Spotify Track" ||
    effectiveTitle.startsWith("Track ") ||
    effectiveTitle.startsWith("ext-spotify-") ||
    effectiveTitle.startsWith("spotify-");
  const isInitiallyGenericArtist =
    !effectiveArtist ||
    /^(?:spotify|spotify\s*artist|apple|apple\s*music|artist|youtube|soundcloud)$/i.test(effectiveArtist.trim());

  // Try extracting Spotify or Apple track URL metadata natively first (includes exact artistName without CORS),
  // then fall back to Spotify oEmbed if native embed metadata is unavailable.
  let spotifyTrackUrl = "";
  if (track.pageUrl && (track.pageUrl.includes("open.spotify.com/track/") || track.pageUrl.includes("music.apple.com/"))) {
    spotifyTrackUrl = track.pageUrl;
  } else if (track.source === "spotify") {
    const rawId = track.id.replace(/^(?:ext-)?(?:spotify-)?/, "");
    if (/^[a-zA-Z0-9]{16,32}$/.test(rawId)) {
      spotifyTrackUrl = `https://open.spotify.com/track/${rawId}`;
    }
  }

  let foundOembedTitle = false;
  if (spotifyTrackUrl && (isInitiallyGenericTitle || isInitiallyGenericArtist)) {
    const nativeResolved = await resolveExternalLinkNative(spotifyTrackUrl);
    const nativeFirst = nativeResolved?.tracks?.[0];
    if (nativeFirst?.title) {
      effectiveTitle = nativeFirst.title;
      foundOembedTitle = true;
      if (nativeFirst.artistName && isInitiallyGenericArtist) {
        effectiveArtist = nativeFirst.artistName;
      }
      if (nativeFirst.coverUrl) {
        effectiveCover = nativeFirst.coverUrl;
      }
    } else if (spotifyTrackUrl.includes("open.spotify.com/")) {
      try {
        const oembedRes = await fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent(spotifyTrackUrl)}`);
        if (oembedRes.ok) {
          const odata = (await oembedRes.json()) as { title?: string; thumbnail_url?: string };
          if (odata.title) {
            effectiveTitle = odata.title;
            foundOembedTitle = true;
            if (odata.thumbnail_url) {
              effectiveCover = odata.thumbnail_url;
            }
          }
        }
      } catch {}
    }
  }

  const stillGenericArtist =
    !effectiveArtist ||
    /^(?:spotify|spotify\s*artist|apple|apple\s*music|artist|youtube|soundcloud)$/i.test(effectiveArtist.trim());
  const queryParts = [
    effectiveArtist && !stillGenericArtist ? effectiveArtist : "",
    effectiveTitle && (!isInitiallyGenericTitle || foundOembedTitle) ? effectiveTitle : "",
  ].filter(Boolean);
  const query = queryOverride || queryParts.join(" ").replace(/Spotify\s*Stream/i, "").trim() || effectiveTitle;
  if (!query) return track;

  try {
    let candidates: Track[] = [];
    const hasDirectEngine = isYouTubeDirectAvailable();
    if (hasDirectEngine) {
      const skipLosslessMono = getDataSaverEnabled();
      const [jioSettled, monoSettled, scSettled, ytSettled] = await Promise.allSettled([
        searchJioSaavnDirect(query, 6),
        skipLosslessMono ? Promise.resolve([] as Track[]) : searchMonochromeDirect(query, 6),
        searchSoundCloudDirect(query, 6),
        searchYouTubeDirect(query, 8),
      ]);
      const jioList = jioSettled.status === "fulfilled" && jioSettled.value ? jioSettled.value : [];
      const monoList = monoSettled.status === "fulfilled" && monoSettled.value ? monoSettled.value : [];
      const scList = scSettled.status === "fulfilled" && scSettled.value ? scSettled.value : [];
      const ytList = ytSettled.status === "fulfilled" && ytSettled.value ? ytSettled.value : [];
      candidates = [...jioList, ...monoList, ...scList, ...ytList];
    }
    if (!hasDirectEngine && candidates.length === 0) {
      const searchRes = await api.searchExternal(query, "youtube", 10);
      if (searchRes.results && searchRes.results.length > 0) {
        candidates = searchRes.results;
      }
    }
    if (candidates.length === 0) {
      const scDirect = await searchSoundCloudDirect(query, 6);
      if (scDirect && scDirect.length > 0) {
        candidates = scDirect;
      }
    }
    if (!hasDirectEngine && candidates.length === 0) {
      const directFallback = await api.searchExternal(query, "direct", 6).catch(() => null);
      if (directFallback?.results && directFallback.results.length > 0) {
        candidates = directFallback.results;
      }
    }

    if (candidates.length > 0) {
      const hasKnownTitle = Boolean(effectiveTitle) && (!isInitiallyGenericTitle || foundOembedTitle);
      const cleanArtist = effectiveArtist && !stillGenericArtist ? effectiveArtist : "";
      const artistFirst = cleanArtist.toLowerCase().split(/[,&]|feat|ft/i)[0]?.trim() || "";
      const rankedCandidates: Track[] = [];
      const seenCandidateIds = new Set<string>();
      const pushCandidate = (c: Track | undefined) => {
        if (!c || !c.id || seenCandidateIds.has(c.id)) return;
        seenCandidateIds.add(c.id);
        rankedCandidates.push(c);
      };

      if (hasKnownTitle) {
        // Tier 1: strict title + artist + duration match
        for (const c of candidates) {
          if (
            isMatchingExternalFallback(
              effectiveTitle,
              cleanArtist,
              c.title,
              c.artistName,
              isInitiallyGenericTitle ? undefined : track.durationSec,
              c.durationSec,
            )
          ) {
            pushCandidate(c);
          }
        }

        // Tier 2: relaxed duration/word match so legitimate uploads with slight metadata differences still play
        const coreTokens = effectiveTitle
          .toLowerCase()
          .replace(/[^\p{L}\p{N}\s]/gu, " ")
          .split(/\s+/)
          .filter((w) => w.length >= 2);
        for (const c of candidates) {
          if (hasUnofficialMirrorNoise(effectiveTitle, cleanArtist, c.title, c.artistName, c.pageUrl)) {
            continue;
          }
          if (track.durationSec > 20 && c.durationSec > 20 && Math.abs(track.durationSec - c.durationSec) > 45) {
            continue;
          }
          const cTitleNorm = c.title.toLowerCase().replace(/[_./\\|]+/g, " ");
          const cHay = `${cTitleNorm} ${(c.artistName || "").toLowerCase()}`;
          const hitCount = coreTokens.filter((tok) => cTitleNorm.includes(tok)).length;
          const hasTitleHit = coreTokens.length === 0 || hitCount >= Math.ceil(coreTokens.length * 0.6);
          const hasArtistHit = !artistFirst || artistFirst.length < 2 || cHay.includes(artistFirst);
          if (hasTitleHit && hasArtistHit) {
            pushCandidate(c);
          }
        }

        // Tier 3: playable non-short candidate with matching artist, matching title recall, and sane duration
        // (never return unrelated DJ remixes, mashups, or unverified random fallback tracks)
        for (const c of candidates) {
          if (hasUnofficialMirrorNoise(effectiveTitle, cleanArtist, c.title, c.artistName, c.pageUrl)) {
            continue;
          }
          if (track.durationSec > 20 && c.durationSec > 20 && Math.abs(track.durationSec - c.durationSec) > 60) {
            continue;
          }
          const cTitleNorm = c.title.toLowerCase().replace(/[_./\\|]+/g, " ");
          const cHay = `${cTitleNorm} ${(c.artistName || "").toLowerCase()}`;
          const hasArtistHit = !artistFirst || artistFirst.length < 2 || cHay.includes(artistFirst);
          const hitCount = coreTokens.filter((tok) => cTitleNorm.includes(tok)).length;
          const hasTitleHit = coreTokens.length === 0 || hitCount >= Math.ceil(coreTokens.length * 0.6);
          if (
            hasArtistHit &&
            hasTitleHit &&
            (c.durationSec <= 0 || (c.durationSec >= 30 && c.durationSec <= 600))
          ) {
            pushCandidate(c);
          }
        }
      } else {
        for (const c of candidates.slice(0, 3)) {
          pushCandidate(c);
        }
      }

      let bestMatch: Track | undefined = rankedCandidates[0];
      if (isYouTubeDirectAvailable() && rankedCandidates.length > 0) {
        let verifiedMatch: Track | undefined;
        // 1. Fast-start YouTube probes first (<1s TTFB with BotGuard + PoToken)
        for (const cand of rankedCandidates.slice(0, 3)) {
          const candYtId = extractYouTubeIdClient(cand.pageUrl || cand.audioUrl || cand.id);
          if (candYtId) {
            const probed = await resolveYouTubeStreamDirect(candYtId).catch(() => null);
            if (probed?.url) {
              verifiedMatch = {
                ...cand,
                durationSec: probed.durationSec > 0 ? probed.durationSec : cand.durationSec,
              };
              break;
            }
          }
        }
        // 2. Fall back to matched SoundCloud candidate if YouTube didn't resolve cleanly
        if (!verifiedMatch) {
          const matchedSc = rankedCandidates.find(
            (cand) =>
              cand.source === "soundcloud" &&
              !hasUnofficialMirrorNoise(effectiveTitle, cleanArtist, cand.title, cand.artistName, cand.pageUrl),
          );
          if (matchedSc) {
            verifiedMatch = matchedSc;
          } else {
            try {
              const scMirrors = await searchSoundCloudDirect(query, 6);
              if (scMirrors && scMirrors.length > 0) {
                const strictSc = scMirrors.find((sc) =>
                  !hasUnofficialMirrorNoise(effectiveTitle, cleanArtist, sc.title, sc.artistName, sc.pageUrl) &&
                  isMatchingExternalFallback(
                    effectiveTitle,
                    cleanArtist,
                    sc.title,
                    sc.artistName,
                    isInitiallyGenericTitle ? undefined : track.durationSec,
                    sc.durationSec,
                  ),
                );
                verifiedMatch =
                  strictSc ||
                  scMirrors.find(
                    (sc) =>
                      !hasUnofficialMirrorNoise(effectiveTitle, cleanArtist, sc.title, sc.artistName, sc.pageUrl) &&
                      (sc.durationSec <= 0 ||
                        track.durationSec <= 20 ||
                        Math.abs(track.durationSec - sc.durationSec) <= 30) &&
                      (!artistFirst || `${sc.title} ${sc.artistName}`.toLowerCase().includes(artistFirst)),
                  );
              }
            } catch {}
          }
        }
        // 3. Fall back to Monochrome Lossless ONLY as backup (skipped in Data Saver mode to save mobile data)
        if (!verifiedMatch && !getDataSaverEnabled()) {
          const monoMatch = rankedCandidates.find(
            (cand) =>
              cand.audioUrl &&
              cand.audioUrl.includes("tracks.monochrome.st/track/") &&
              !hasMismatchedVersionQualifier(effectiveTitle, cand.title),
          );
          if (monoMatch) {
            verifiedMatch = monoMatch;
          }
        }
        if (verifiedMatch) {
          bestMatch = verifiedMatch;
        } else if (
          bestMatch &&
          extractYouTubeIdClient(bestMatch.pageUrl || bestMatch.audioUrl || bestMatch.id)
        ) {
          // Never return an unverified failed YouTube candidate as resolved
          return track;
        }
      }

      if (!bestMatch) {
        return track;
      }
      const finalTitle = foundOembedTitle || !isInitiallyGenericTitle ? effectiveTitle : bestMatch.title;
      const finalArtist = effectiveArtist && !stillGenericArtist ? effectiveArtist : bestMatch.artistName;
      // Do NOT await remote cover search on the critical playback path; use existing artwork
      // or YouTube match thumbnail immediately so audio starts without network cover stalls.
      const cleanExistingCover =
        effectiveCover && !effectiveCover.includes("unsplash") && !effectiveCover.includes("/api/stream/external-cover")
          ? effectiveCover
          : "";
      const finalCover = cleanExistingCover || bestMatch.coverUrl || effectiveCover || "";
      const resolvedTitleFa =
        track.titleFa && track.titleFa.trim().toLowerCase() !== "spotify stream" && track.titleFa.trim().toLowerCase() !== "spotify track"
          ? track.titleFa
          : finalTitle;

      const resolved: Track = {
        ...track,
        title: finalTitle,
        titleFa: resolvedTitleFa,
        artistName: finalArtist,
        artistNameFa:
          track.artistNameFa && track.artistNameFa !== "اسپاتیفای"
            ? track.artistNameFa
            : finalArtist,
        coverUrl: finalCover,
        audioUrl: bestMatch.audioUrl,
        pageUrl: bestMatch.pageUrl || track.pageUrl,
        genre: track.genre && track.genre !== "Spotify Stream" ? track.genre : "Spotify",
        qualityLabel: "Spotify High",
        durationSec: bestMatch.durationSec || track.durationSec,
        waveform: bestMatch.waveform || track.waveform,
      };
      externalTracksCache.set(track.id, resolved);
      streamResolutionCache.set(track.id, { track: resolved, resolvedAt: Date.now() });
      // Speculatively pre-resolve the underlying direct CDN stream URL so playTrack starts faster.
      if (isYouTubeDirectAvailable()) {
        const bestYt = extractYouTubeIdClient(bestMatch.pageUrl || bestMatch.audioUrl || bestMatch.id);
        if (bestYt) {
          void prefetchExternalStreamDirect({ videoId: bestYt });
        } else if (bestMatch.pageUrl && bestMatch.pageUrl.includes("soundcloud.com/")) {
          void prefetchExternalStreamDirect({ soundcloudUrl: bestMatch.pageUrl });
        }
      }
      if (!cleanExistingCover) {
        // Hydrate crisp square cover asynchronously without blocking audio startup.
        void resolveTrackCoversBatch([{ id: track.id, title: finalTitle, artistName: finalArtist }])
          .then((enrichedMap) => {
            const crispCover = enrichedMap[track.id];
            if (crispCover) {
              const updated = { ...resolved, coverUrl: crispCover };
              externalTracksCache.set(track.id, updated);
              streamResolutionCache.set(track.id, { track: updated, resolvedAt: Date.now() });
            }
          })
          .catch(() => {});
      }
      return resolved;
    }
  } catch {}

  return track;
}

/**
 * Resolves SoundCloud track metadata if generic via SoundCloud oEmbed.
 */
export async function resolveSoundCloudTrackStream(track: Track): Promise<Track> {
  if (track.source !== "soundcloud" && !track.id?.includes("soundcloud")) return track;
  const isGeneric =
    !track.title ||
    /^\d{4,}$/.test(track.title.trim()) ||
    track.title === "External Track" ||
    track.title.startsWith("Track ") ||
    track.artistName === "SoundCloud Artist" ||
    track.artistName === "Artist";

  if (!isGeneric) return track;

  const numericFromId = track.id?.match(/ext-soundcloud-(\d{5,})/i)?.[1] || (/^\d{6,}$/.test(track.title?.trim() || "") ? track.title.trim() : "");
  const targetUrl =
    track.pageUrl && track.pageUrl.includes("soundcloud.com/")
      ? track.pageUrl
      : track.audioUrl && track.audioUrl.includes("soundcloud.com/")
        ? extractCanonicalExternalUrl(track.audioUrl, track.id)
        : numericFromId
          ? `https://api.soundcloud.com/tracks/${numericFromId}`
          : "";
  if (targetUrl) {
    try {
      const res = await fetch(`https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(targetUrl)}`);
      if (res.ok) {
        const data = (await res.json()) as { title?: string; author_name?: string; thumbnail_url?: string };
        const cleanAuthor = (data.author_name || "").trim();
        let cleanTitle = (data.title || "").trim();
        if (cleanAuthor && cleanTitle.toLowerCase().endsWith(` by ${cleanAuthor.toLowerCase()}`)) {
          cleanTitle = cleanTitle.slice(0, cleanTitle.length - cleanAuthor.length - 4).trim();
        }
        const resolved: Track = {
          ...track,
          title: cleanTitle || track.title,
          titleFa: cleanTitle || track.titleFa || track.title,
          artistName: cleanAuthor || track.artistName,
          artistNameFa: cleanAuthor || track.artistNameFa || track.artistName,
          coverUrl: (data.thumbnail_url ? data.thumbnail_url.replace("-large.", "-t500x500.") : "") || track.coverUrl,
          pageUrl: track.pageUrl || targetUrl,
        };
        externalTracksCache.set(track.id, resolved);
        return resolved;
      }
    } catch {}
  }
  return track;
}

let authToken: string | null = null;
let currentRefreshToken: string | null = null;
let refreshInProgress: Promise<string | null> | null = null;

export type AuthTokenListener = (hasToken: boolean) => void;
const authTokenListeners = new Set<AuthTokenListener>();

export function onAuthTokensChanged(listener: AuthTokenListener): () => void {
  authTokenListeners.add(listener);
  return () => {
    authTokenListeners.delete(listener);
  };
}

export function setApiTokens(token: string | null, newRefreshToken?: string | null) {
  authToken = token;
  setMediaAuthToken(token);
  clearGlobalAccessCache();
  if (token) {
    void secureStorage.setItem("soundify_token", token);
  } else {
    void secureStorage.removeItem("soundify_token");
    clearCatalogCache();
  }

  if (newRefreshToken !== undefined) {
    currentRefreshToken = newRefreshToken;
    if (newRefreshToken) {
      void secureStorage.setItem("soundify_refresh_token", newRefreshToken);
    } else {
      void secureStorage.removeItem("soundify_refresh_token");
    }
  }

  const hasToken = Boolean(token);
  for (const listener of authTokenListeners) {
    try {
      listener(hasToken);
    } catch {}
  }
}

export function setApiToken(token: string | null) {
  setApiTokens(token);
}

export function getApiToken(): string | null {
  if (authToken) return authToken;
  authToken = secureStorage.getItemSync("soundify_token");
  if (authToken) setMediaAuthToken(authToken);
  return authToken;
}

export async function getApiTokenAsync(): Promise<string | null> {
  if (authToken) return authToken;
  authToken = await secureStorage.getItem("soundify_token");
  if (authToken) setMediaAuthToken(authToken);
  return authToken;
}

export function getRefreshToken(): string | null {
  if (currentRefreshToken) return currentRefreshToken;
  currentRefreshToken = secureStorage.getItemSync("soundify_refresh_token");
  return currentRefreshToken;
}

export async function getRefreshTokenAsync(): Promise<string | null> {
  if (currentRefreshToken) return currentRefreshToken;
  currentRefreshToken = await secureStorage.getItem("soundify_refresh_token");
  return currentRefreshToken;
}

async function attemptTokenRefresh(): Promise<string | null> {
  if (refreshInProgress) return refreshInProgress;

  refreshInProgress = (async () => {
    try {
      const refreshTokenValue = await getRefreshTokenAsync();
      if (!refreshTokenValue) {
        setApiTokens(null, null);
        return null;
      }

      const refreshUrl = resolveApiUrl("/api/mobile/v1/auth/refresh");
      const res = await fetch(refreshUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Client-Platform": "Android",
          "X-App-Version": APP_VERSION,
        },
        body: JSON.stringify({ refreshToken: refreshTokenValue }),
      });

      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          setApiTokens(null, null);
        }
        return null;
      }

      const data = (await res.json()) as TokenRefreshResponse;
      if (data?.token) {
        setApiTokens(data.token, data.refreshToken || refreshTokenValue);
        return data.token;
      }
      setApiTokens(null, null);
      return null;
    } catch {
      return null;
    } finally {
      refreshInProgress = null;
    }
  })();

  return refreshInProgress;
}

const CATALOG_CACHE_PREFIX = "soundify_catalog_swr_v1:";
const memoryCatalogCache = new Map<string, { ts: number; data: unknown }>();
let memoryNormalizedTracks: { ts: number; tracks: Track[] } | null = null;
let memoryGenresCache: { ts: number; genres: Array<{ genre: string; count: number }> } | null = null;
const pendingCatalogPersistTimers = new Map<string, ReturnType<typeof setTimeout>>();
const inFlightGetRequests = new Map<string, Promise<unknown>>();
const MAX_PERSISTED_CATALOG_TRACKS = 800;

function readCatalogCache<T>(key: string, maxAgeMs = 15 * 60 * 1000): T | null {
  const mem = memoryCatalogCache.get(key);
  if (mem && Date.now() - mem.ts <= maxAgeMs) {
    return mem.data as T;
  }
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(`${CATALOG_CACHE_PREFIX}${key}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { ts?: number; data?: T };
    if (parsed && typeof parsed.ts === "number" && Date.now() - parsed.ts <= maxAgeMs && parsed.data !== undefined) {
      memoryCatalogCache.set(key, { ts: parsed.ts, data: parsed.data });
      return parsed.data;
    }
  } catch {}
  return null;
}

function writeCatalogCache<T>(key: string, data: T): void {
  const ts = Date.now();
  memoryCatalogCache.set(key, { ts, data });
  if (key === "tracks") {
    memoryNormalizedTracks = null;
  }
  if (typeof window === "undefined") return;
  const existingTimer = pendingCatalogPersistTimers.get(key);
  if (existingTimer) {
    clearTimeout(existingTimer);
    pendingCatalogPersistTimers.delete(key);
  }
  const flush = () => {
    pendingCatalogPersistTimers.delete(key);
    try {
      const persistedData =
        key === "tracks" && Array.isArray(data)
          ? data.slice(0, 800).map((item) => {
              if (item && typeof item === "object" && "waveform" in item) {
                return { ...(item as Track), waveform: [] };
              }
              return item;
            })
          : data;
      window.localStorage.setItem(`${CATALOG_CACHE_PREFIX}${key}`, JSON.stringify({ ts, data: persistedData }));
    } catch {
      // Ignore storage quota errors
    }
  };
  const timer = setTimeout(() => {
    if (typeof window !== "undefined" && "requestIdleCallback" in window) {
      (window as unknown as { requestIdleCallback: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback(
        flush,
        { timeout: 1500 },
      );
    } else {
      flush();
    }
  }, 1200);
  pendingCatalogPersistTimers.set(key, timer);
}

export function clearCatalogCache(): void {
  memoryCatalogCache.delete("tracks");
  memoryCatalogCache.delete("playlists");
  memoryNormalizedTracks = null;
  memoryGenresCache = null;
  for (const timer of pendingCatalogPersistTimers.values()) {
    clearTimeout(timer);
  }
  pendingCatalogPersistTimers.clear();
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(`${CATALOG_CACHE_PREFIX}tracks`);
    window.localStorage.removeItem(`${CATALOG_CACHE_PREFIX}playlists`);
  } catch {
    // Ignore storage errors
  }
}

export function getCachedCatalogTracks(): Track[] | null {
  if (!getApiToken()) return null;
  if (memoryNormalizedTracks && Date.now() - memoryNormalizedTracks.ts <= 15 * 60 * 1000) {
    return memoryNormalizedTracks.tracks;
  }
  try {
    const cached = readCatalogCache<Track[]>("tracks");
    if (!Array.isArray(cached) || cached.length === 0) return null;
    const sanitized = cached
      .filter((tr): tr is Track => Boolean(tr && typeof tr === "object" && typeof tr.id === "string" && tr.id))
      .map(normalizeTrack);
    if (sanitized.length > 0) {
      memoryNormalizedTracks = { ts: Date.now(), tracks: sanitized };
      return sanitized;
    }
    return null;
  } catch {
    return null;
  }
}

export function getCachedCatalogPlaylists(): Playlist[] | null {
  if (!getApiToken()) return null;
  try {
    const cached = readCatalogCache<Playlist[]>("playlists");
    if (!Array.isArray(cached) || cached.length === 0) return null;
    const sanitized = cached
      .filter((pl): pl is Playlist => Boolean(pl && typeof pl === "object" && typeof pl.id === "string" && pl.id))
      .map(normalizePlaylist);
    return sanitized.length > 0 ? sanitized : null;
  } catch {
    return null;
  }
}

export function getCachedCatalogArtists(): Artist[] | null {
  const cached = readCatalogCache<Artist[]>("artists");
  return Array.isArray(cached) && cached.length > 0 ? cached : null;
}

async function executeFetch(path: string, init: RequestInit, token: string | null): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("X-App-Version", APP_VERSION);
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  } else {
    headers.delete("Authorization");
  }
  if (!(init.body instanceof FormData) && init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const fullUrl = resolveApiUrl(path);

  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  let signal = init.signal;
  if (!signal) {
    const controller = new AbortController();
    signal = controller.signal;
    const isTestEnv = typeof process !== "undefined" && (process.env?.NODE_ENV === "test" || Boolean(process.env?.VITEST));
    const isExternalLongOp =
      path.includes("/api/external/") ||
      path.includes("/api/mobile/v1/external") ||
      path.includes("/api/mobile/v1/youtube") ||
      path.includes("/api/mobile/v1/soundcloud") ||
      path.includes("/api/mobile/v1/spotify") ||
      path.includes("/api/youtube") ||
      path.includes("/api/soundcloud") ||
      path.includes("/api/spotify") ||
      path.includes("/api/stream/") ||
      path.includes("/api/admin/external") ||
      path.includes("/api/admin/ytdlp") ||
      path.includes("/lyrics/translate");
    const defaultTimeout = isTestEnv ? 2000 : isExternalLongOp ? 35000 : 8500;
    timeoutId = setTimeout(() => controller.abort(), defaultTimeout);
  }

  try {
    const res = await fetch(fullUrl, {
      cache: init.cache ?? "no-store",
      ...init,
      signal,
      headers,
      credentials: "include",
    });
    return res;
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
  }
}

async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  // If a token refresh is currently in progress, wait for it before dispatching new protected requests
  if (
    refreshInProgress &&
    !path.includes("/auth/login") &&
    !path.includes("/auth/refresh") &&
    !path.includes("/auth/register")
  ) {
    try {
      await refreshInProgress;
    } catch {}
  }

  const token = await getApiTokenAsync();
  const method = (init.method || "GET").toUpperCase();
  const canDeduplicate = method === "GET" && !init.signal;
  const dedupKey = canDeduplicate ? `${resolveApiUrl(path)}::${token ? "auth" : "anon"}` : "";

  if (canDeduplicate) {
    const existing = inFlightGetRequests.get(dedupKey);
    if (existing) {
      return existing as Promise<T>;
    }
  }

  const runRequest = async (): Promise<T> => {
    try {
      let res = await executeFetch(path, init, token);

      // Auto-refresh access token on 401 Unauthorized for protected endpoints
      if (
        res.status === 401 &&
        !path.includes("/auth/login") &&
        !path.includes("/auth/refresh") &&
        !path.includes("/auth/register")
      ) {
        const refreshedToken = await attemptTokenRefresh();
        if (refreshedToken) {
          res = await executeFetch(path, init, refreshedToken);
        }
      }

      if (!res.ok) {
        let errMsg = `HTTP ${res.status}`;
        let errCode: string | undefined;
        let errData: unknown;
        try {
          const data = (await res.json()) as { error?: string; errorFa?: string; errorEn?: string; code?: string; message?: string; minSupportedVersion?: string };
          errData = data;
          errCode = data.code;
          errMsg = data.message || data.error || data.errorFa || errMsg;
        } catch {
          // ignore
        }

        if (res.status === 426 || errCode === "APP_UPDATE_REQUIRED") {
          const typedData = errData as { error?: string; errorFa?: string; errorEn?: string; code?: string; message?: string; minSupportedVersion?: string } | undefined;
          triggerAppUpdateRequired({
            minSupportedVersion: typedData?.minSupportedVersion || MIN_SERVER_SUPPORTED_VERSION,
            message: errMsg,
            messageFa: typedData?.errorFa || typedData?.message,
            messageEn: typedData?.errorEn || typedData?.message,
          });
        }

        throw new ApiError(errMsg, res.status, errCode, errData);
      }

      reportNetworkSuccess();
      setServerConnectivityStatus("online");
      return (await res.json()) as T;
    } catch (err: unknown) {
      const isNetworkErr =
        (typeof navigator !== "undefined" && navigator.onLine === false) ||
        (err instanceof TypeError && (err.message.includes("fetch") || err.message.includes("network") || err.message.includes("Failed"))) ||
        (err as Error)?.name === "AbortError" ||
        String((err as Error)?.message || "").toLowerCase().includes("offline") ||
        String((err as Error)?.message || "").toLowerCase().includes("networkerror") ||
        String((err as Error)?.message || "").toLowerCase().includes("econnrefused") ||
        String((err as Error)?.message || "").toLowerCase().includes("etimedout");

      if (isNetworkErr) {
        const wasCallerAborted = Boolean(init.signal?.aborted);
        if (!wasCallerAborted) {
          // Delegate offline transitions to networkResilience (requires consecutive active probe
          // failures) so a single slow request or VPN jitter never flaps the header pill offline.
          reportNetworkFailure();
        }
        const offlineErr = new Error("Network offline");
        Object.assign(offlineErr, { isOffline: true, originalError: err });
        throw offlineErr;
      }
      throw err;
    }
  };

  if (!canDeduplicate) {
    return runRequest();
  }

  const promise = runRequest().finally(() => {
    inFlightGetRequests.delete(dedupKey);
  });
  inFlightGetRequests.set(dedupKey, promise);
  return promise;
}

export function compactConnectTrackMetadata(track?: Partial<Track> | null) {
  if (!track || !track.id) return undefined;
  const cover =
    track.coverUrl &&
    !track.coverUrl.startsWith("blob:") &&
    !track.coverUrl.startsWith("data:") &&
    !track.coverUrl.startsWith("file:") &&
    !track.coverUrl.startsWith("content:")
      ? track.coverUrl.slice(0, 1200)
      : undefined;
  return {
    id: track.id,
    title: track.title,
    titleFa: track.titleFa,
    artistName: track.artistName,
    artistNameFa: track.artistNameFa,
    album: track.album,
    albumFa: track.albumFa,
    durationSec: typeof track.durationSec === "number" && Number.isFinite(track.durationSec) ? track.durationSec : 0,
    coverUrl: cover,
    pageUrl: track.pageUrl,
    source: track.source,
  };
}

export function normalizeTrack(track: Track): Track {
  if (!track || typeof track !== "object") return track;
  const explicitFlag =
    typeof track.isExplicit === "boolean"
      ? track.isExplicit
      : typeof track.explicit === "boolean"
        ? track.explicit
        : undefined;
  const cleanTitle = typeof track.title === "string" ? track.title : String(track.title ?? "");
  const rawTitleFa = typeof track.titleFa === "string" ? track.titleFa.trim() : "";
  const lowerTitleFa = rawTitleFa.toLowerCase();
  const isGenericTitleFa =
    !rawTitleFa ||
    lowerTitleFa === "spotify stream" ||
    lowerTitleFa === "spotify track" ||
    lowerTitleFa === "youtube music" ||
    lowerTitleFa === "youtube stream" ||
    lowerTitleFa === "soundcloud track" ||
    lowerTitleFa === "external track";
  const resolvedTitleFa = isGenericTitleFa && cleanTitle ? cleanTitle : (track.titleFa || cleanTitle);
  return {
    ...track,
    title: cleanTitle,
    titleFa: resolvedTitleFa,
    artistName: typeof track.artistName === "string" ? track.artistName : String(track.artistName ?? ""),
    audioUrl: resolveMediaUrl(typeof track.audioUrl === "string" ? track.audioUrl : ""),
    coverUrl: resolveMediaUrl(typeof track.coverUrl === "string" ? track.coverUrl : ""),
    ...(explicitFlag !== undefined ? { isExplicit: explicitFlag } : {}),
  };
}

export function normalizePlaylist(playlist: Playlist): Playlist {
  if (!playlist || typeof playlist !== "object") return playlist;
  return {
    ...playlist,
    coverUrls: Array.isArray(playlist.coverUrls)
      ? playlist.coverUrls
          .filter((u): u is string => typeof u === "string" && u.length > 0)
          .map((u) => resolveMediaUrl(u))
      : [],
  };
}

export const api = {
  async getGenres(): Promise<{
    genres: Array<{ genre: string; count: number }>;
    archiveLocked?: boolean;
  }> {
    if (!getApiToken()) {
      return { genres: [], archiveLocked: true };
    }
    if (memoryGenresCache && Date.now() - memoryGenresCache.ts <= 60 * 1000) {
      return { genres: memoryGenresCache.genres, archiveLocked: false };
    }
    try {
      const res = await apiFetch<{
        genres?: Array<{ genre: string; count: number }>;
        archiveLocked?: boolean;
      }>("/api/genres");
      if (res?.archiveLocked) {
        memoryGenresCache = null;
        return { genres: [], archiveLocked: true };
      }
      const list = Array.isArray(res?.genres)
        ? res.genres.filter((g) => g && typeof g.genre === "string" && g.genre.trim().length > 0)
        : [];
      if (list.length > 0) {
        memoryGenresCache = { ts: Date.now(), genres: list };
      }
      return { genres: list, archiveLocked: false };
    } catch {
      return { genres: memoryGenresCache?.genres ?? [], archiveLocked: false };
    }
  },

  async getTracks(params?: { q?: string; genre?: string; mood?: string; sort?: string; liked?: boolean; reposted?: boolean; limit?: number }): Promise<{
    tracks: Track[];
    archiveLocked?: boolean;
    archiveReason?: string;
    globalArchiveEnabled?: boolean;
    errorFa?: string;
  }> {
    if (params?.q && isSearchQuerySensitive(params.q)) {
      return { tracks: [] };
    }
    if (!getApiToken()) {
      clearCatalogCache();
      return { tracks: [], archiveLocked: true, archiveReason: "auth_required" };
    }
    const isDefaultCatalogQueryEarly =
      !params?.q &&
      (!params?.genre || params.genre === "all") &&
      (!params?.mood || params.mood === "all") &&
      !params?.liked &&
      !params?.reposted &&
      !params?.sort &&
      (!params?.limit || params.limit >= 250);
    if (isDefaultCatalogQueryEarly) {
      const freshMem = memoryCatalogCache.get("tracks");
      if (freshMem && Date.now() - freshMem.ts <= 3000 && Array.isArray(freshMem.data) && freshMem.data.length > 0) {
        return { tracks: freshMem.data as Track[], archiveLocked: false };
      }
    }
    try {
      const qs = new URLSearchParams();
      if (params?.q) qs.set("q", params.q);
      if (params?.genre && params.genre !== "all") qs.set("genre", params.genre);
      if (params?.mood && params.mood !== "all") qs.set("mood", params.mood);
      if (params?.sort) qs.set("sort", params.sort);
      qs.set("limit", String(params?.limit || 1500));
      if (params?.liked) qs.set("liked", "true");
      if (params?.reposted) qs.set("reposted", "true");
      const suffix = qs.toString() ? `?${qs.toString()}` : "";
      const res = await apiFetch<{
        tracks: Track[];
        archiveLocked?: boolean;
        archiveReason?: string;
        globalArchiveEnabled?: boolean;
        error?: string;
        errorFa?: string;
      }>(`/api/mobile/v1/tracks${suffix}`);
      if (res?.archiveLocked) {
        if (!params?.liked && !params?.reposted) {
          clearCatalogCache();
        }
        return {
          tracks: Array.isArray(res.tracks) ? res.tracks.map(normalizeTrack) : [],
          archiveLocked: true,
          archiveReason: res.archiveReason,
          globalArchiveEnabled: res.globalArchiveEnabled,
          errorFa: res.errorFa,
        };
      }
      if (res?.tracks && Array.isArray(res.tracks)) {
        const normalized = res.tracks.map(normalizeTrack);
        const serverOnlyCatalog = normalized.filter(
          (t) =>
            !t.id.startsWith("device-") &&
            !t.id.startsWith("local-") &&
            !t.id.startsWith("web-local-") &&
            !t.id.startsWith("offline-") &&
            !(t.id.startsWith("ext-") && (!t.audioUrl || !t.audioUrl.includes("/api/tracks/"))),
        );
        let filtered = filterSensitiveTracks(serverOnlyCatalog);
        if (params?.liked) {
          filtered = filtered.filter((t) => Boolean(t.likedByMe));
        }
        if (params?.reposted) {
          filtered = filtered.filter((t) => Boolean(t.repostedByMe));
        }
        const isDefaultCatalogQuery =
          !params?.q &&
          (!params?.genre || params.genre === "all") &&
          (!params?.mood || params.mood === "all") &&
          !params?.liked &&
          !params?.reposted &&
          !params?.sort;
        if (isDefaultCatalogQuery && filtered.length > 0) {
          writeCatalogCache("tracks", filtered);
        }
        return { tracks: filtered, archiveLocked: false };
      }
    } catch {
      // Backend unreachable or offline: try cached live server catalog only when authenticated
    }

    const filterTrackList = (sourceList: Track[]) => {
      let list = [...sourceList];
      if (params?.liked) list = list.filter((t) => Boolean(t.likedByMe));
      if (params?.reposted) list = list.filter((t) => Boolean(t.repostedByMe));
      if (params?.q) {
        const fold = (s: string) =>
          (s || "")
            .replace(/[\u200c\u200d]/g, " ")
            .replace(/\u064a/g, "\u06cc")
            .replace(/\u0643/g, "\u06a9")
            .toLowerCase();
        const tokens = fold(params.q).trim().split(/\s+/).filter(Boolean);
        list = list.filter((t) => {
          const hay = fold(`${t.title} ${t.titleFa || ""} ${t.artistName} ${t.artistNameFa || ""} ${t.album || ""} ${t.genre || ""}`);
          return tokens.every((tok) => hay.includes(tok));
        });
      }
      if (params?.genre && params.genre !== "all") {
        list = list.filter((t) => t.genre.toLowerCase() === params.genre!.toLowerCase());
      }
      if (params?.mood && params.mood !== "all") {
        list = list.filter((t) => t.mood.toLowerCase() === params.mood!.toLowerCase());
      }
      return filterSensitiveTracks(list).map(normalizeTrack);
    };

    const cachedLiveTracks = getCachedCatalogTracks();
    if (cachedLiveTracks && cachedLiveTracks.length > 0) {
      return { tracks: filterTrackList(cachedLiveTracks) };
    }

    return { tracks: [], archiveLocked: true, archiveReason: "offline" };
  },
  async searchExternal(
    q: string,
    source: "all" | "youtube" | "soundcloud" | "spotify" | "apple" | "deezer" | "direct" = "all",
    limit = 32,
    options?: {
      page?: number;
      forceRefresh?: boolean;
      onPartialResults?: (tracks: Track[]) => void;
    },
  ): Promise<{
    query: string;
    source: string;
    results: Track[];
    total: number;
    error?: string;
    code?: string;
  }> {
    const cleanQ = q.trim();
    if (!cleanQ || cleanQ.length < 2) {
      return { query: q, source, results: [], total: 0 };
    }

    // Gracefully filter out politically sensitive keywords to protect user & app owner
    if (isSearchQuerySensitive(cleanQ)) {
      return { query: q, source, results: [], total: 0 };
    }

    // Direct Spotify Track URL resolution: fetch metadata via Spotify oEmbed and map to YouTube
    let effectiveQuery = cleanQ;
    let spotifyTitle: string | null = null;
    let spotifyCover: string | null = null;
    const isSpotifyUrl = /https?:\/\/open\.spotify\.com\/track\/([a-zA-Z0-9]+)/i.test(cleanQ);

    if (isSpotifyUrl) {
      try {
        const oembedUrl = `https://open.spotify.com/oembed?url=${encodeURIComponent(cleanQ)}`;
        const oembedRes = await fetch(oembedUrl);
        if (oembedRes.ok) {
          const odata = (await oembedRes.json()) as { title?: string; thumbnail_url?: string };
          if (odata.title) {
            spotifyTitle = odata.title;
            effectiveQuery = odata.title;
            spotifyCover = odata.thumbnail_url || null;
          }
        }
      } catch {}
    }

    // Re-check after Spotify metadata resolution
    if (isSearchQuerySensitive(effectiveQuery)) {
      return { query: q, source, results: [], total: 0 };
    }

    const isBlockingAccessOrVersionErr = (err: unknown): boolean =>
      (err instanceof ApiError && (err.status === 403 || err.status === 426 || err.code === "GLOBAL_SEARCH_ACCESS_REQUIRED" || err.code === "APP_UPDATE_REQUIRED")) ||
      (err as { code?: string })?.code === "GLOBAL_SEARCH_ACCESS_REQUIRED" ||
      (err as { code?: string })?.code === "APP_UPDATE_REQUIRED" ||
      String(err).includes("GLOBAL_SEARCH_ACCESS_REQUIRED") ||
      String(err).includes("APP_UPDATE_REQUIRED");

    try {
      const targetSource = isSpotifyUrl ? "youtube" : source;
      const backendLimit = Math.max(8, Math.min(limit, 32));
      const useNativeAudio = isNativeAudioAvailable();
      const useDirectYouTube = isYouTubeDirectAvailable();
      const pageNum = Math.max(1, Math.min(options?.page ?? 1, 6));
      const cacheBuster = options?.forceRefresh ? String(Date.now()) : "";

      if (useDirectYouTube) {
        if (hasPersistedGlobalAccess()) {
          void verifyGlobalSearchAccessFromServer(() => api.me(), false).catch(() => {});
        } else {
          try {
            const accessResult = await Promise.race<boolean | "timeout">([
              verifyGlobalSearchAccessFromServer(() => api.me(), false),
              new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 2200)),
            ]);
            if (accessResult === false) {
              return {
                query: q,
                source,
                results: [],
                total: 0,
                code: "GLOBAL_SEARCH_ACCESS_REQUIRED",
                error: "دسترسی به بخش پخش جهانی نیازمند تایید مدیر است.",
              };
            }
          } catch (permErr) {
            if (isBlockingAccessOrVersionErr(permErr)) {
              throw permErr;
            }
          }
        }
      }

      const normalizeExternalResults = (items: Track[], forcedSourceOverride?: "youtube" | "soundcloud" | "spotify"): Track[] => {
        const normalized = items.map((tr) => {
          const norm = normalizeTrack(tr);
          if (norm.audioUrl && norm.audioUrl.includes("/api/stream/external")) {
            if (useNativeAudio) {
              norm.audioUrl = norm.audioUrl
                .replace(/([?&])fastStart=[^&]*&?/gi, "$1")
                .replace(/[?&]$/, "")
                .replace(/\?&/, "?");
            } else if (!norm.audioUrl.includes("fastStart=")) {
              norm.audioUrl = `${norm.audioUrl}${norm.audioUrl.includes("?") ? "&" : "?"}fastStart=true`;
            }
          }
          if (source === "spotify" || forcedSourceOverride === "spotify" || (isSpotifyUrl && spotifyTitle)) {
            norm.source = "spotify";
            norm.album = "Spotify";
            norm.albumFa = "اسپاتیفای";
            norm.qualityLabel = "Spotify High";
            if (isSpotifyUrl && spotifyCover && (!norm.coverUrl || norm.coverUrl.includes("unsplash"))) {
              norm.coverUrl = spotifyCover;
            }
          }
          externalTracksCache.set(norm.id, norm);
          return norm;
        });
        return filterSensitiveTracks(normalized);
      };

      type ExternalSearchPayload = {
        query: string;
        source: string;
        results: Track[];
        total: number;
        error?: string;
      };

      const fetchSourceBatch = (qStr: string, src: string, lim: number) => {
        const params = new URLSearchParams({
          q: qStr,
          source: src,
          limit: String(lim),
        });
        if (cacheBuster) {
          params.set("_r", cacheBuster);
        }
        return apiFetch<ExternalSearchPayload>(`/api/external/search?${params.toString()}`);
      };

      const fetchProviderSmartBatch = async (qStr: string, src: string, lim: number): Promise<ExternalSearchPayload> => {
        if (useDirectYouTube) {
          try {
            if (src === "all") {
              // Parallel direct fan-out purely on-device when race timed out or returned sparse results
              const [ytSettled, scSettled, apSettled, dzSettled, dpSettled] = await Promise.allSettled([
                searchYouTubeDirect(qStr, Math.min(20, lim)).catch(() => null),
                searchSoundCloudDirect(qStr, Math.min(16, lim)).catch(() => null),
                searchAppleDirect(qStr, Math.min(12, lim)).catch(() => null),
                searchDeezerDirect(qStr, Math.min(12, lim)).catch(() => null),
                searchDirectPortals(qStr, Math.min(8, lim)).catch(() => null),
              ]);
              const bYt = ytSettled.status === "fulfilled" && Array.isArray(ytSettled.value) ? ytSettled.value : [];
              const bSc = scSettled.status === "fulfilled" && Array.isArray(scSettled.value) ? scSettled.value : [];
              const bAp = apSettled.status === "fulfilled" && Array.isArray(apSettled.value) ? apSettled.value : [];
              const bDz = dzSettled.status === "fulfilled" && Array.isArray(dzSettled.value) ? dzSettled.value : [];
              const bDp = dpSettled.status === "fulfilled" && Array.isArray(dpSettled.value) ? dpSettled.value : [];
              const mergedAll: Track[] = [];
              const seenAll = new Set<string>();
              const maxL = Math.max(bYt.length, bSc.length, bAp.length, bDz.length, bDp.length);
              for (let i = 0; i < maxL; i++) {
                for (const bucket of [bAp, bYt, bSc, bDz, bDp]) {
                  const cand = bucket[i];
                  if (!cand) continue;
                  const canon = (cand.pageUrl || "").split("?")[0].toLowerCase();
                  if (seenAll.has(cand.id) || (canon && seenAll.has(canon))) continue;
                  seenAll.add(cand.id);
                  if (canon) seenAll.add(canon);
                  mergedAll.push(cand);
                  if (mergedAll.length >= lim) break;
                }
                if (mergedAll.length >= lim) break;
              }
              return { query: qStr, source: "all", results: mergedAll, total: mergedAll.length };
            }
            if (src === "youtube") {
              const directResults = await searchYouTubeDirect(qStr, lim);
              return {
                query: qStr,
                source: "youtube",
                results: directResults ?? [],
                total: directResults ? directResults.length : 0,
              };
            } else if (src === "soundcloud") {
              const scResults = await searchSoundCloudDirect(qStr, lim);
              return {
                query: qStr,
                source: "soundcloud",
                results: scResults ?? [],
                total: scResults ? scResults.length : 0,
              };
            } else if (src === "apple") {
              const appleResults = await searchAppleDirect(qStr, lim);
              return {
                query: qStr,
                source: "apple",
                results: appleResults ?? [],
                total: appleResults ? appleResults.length : 0,
              };
            } else if (src === "deezer") {
              const deezerResults = await searchDeezerDirect(qStr, lim);
              return {
                query: qStr,
                source: "deezer",
                results: deezerResults ?? [],
                total: deezerResults ? deezerResults.length : 0,
              };
            } else if (src === "direct") {
              const directPortalResults = await searchDirectPortals(qStr, lim);
              return {
                query: qStr,
                source: "direct",
                results: directPortalResults ?? [],
                total: directPortalResults ? directPortalResults.length : 0,
              };
            } else if (src === "spotify") {
              const [apSettled, dzSettled] = await Promise.allSettled([
                searchAppleDirect(qStr, Math.min(14, lim)),
                searchDeezerDirect(qStr, Math.min(12, lim)),
              ]);
              const apRaw = apSettled.status === "fulfilled" ? apSettled.value : null;
              const dzRaw = dzSettled.status === "fulfilled" ? dzSettled.value : null;
              const apItems = Array.isArray(apRaw) ? apRaw : [];
              const dzItems = Array.isArray(dzRaw) ? dzRaw : [];
              const interleaved: Track[] = [];
              const seenSpot = new Set<string>();
              const pushSpot = (item: Track) => {
                const key = `${(item.title || "").toLowerCase()}::${(item.artistName || "").toLowerCase()}`;
                if (seenSpot.has(key)) return;
                seenSpot.add(key);
                interleaved.push({
                  ...item,
                  source: "spotify",
                  album: "Spotify",
                  albumFa: "اسپاتیفای",
                  qualityLabel: "Spotify Studio",
                });
              };
              const maxLen = Math.max(apItems.length, dzItems.length);
              for (let i = 0; i < maxLen; i++) {
                if (apItems[i]) pushSpot(apItems[i]);
                if (dzItems[i]) pushSpot(dzItems[i]);
                if (interleaved.length >= lim) break;
              }
              return { query: qStr, source: "spotify", results: interleaved, total: interleaved.length };
            }
          } catch {
            // Keep Android native search 100% on-device even if a provider call rejects
          }
          return { query: qStr, source: src, results: [], total: 0 };
        }
        return fetchSourceBatch(qStr, src, lim);
      };

      let res: ExternalSearchPayload | undefined;

      // Multi-page discovery expansion (`page >= 2`) to fetch fresh related tracks via query variations
      if (pageNum >= 2 && !isSpotifyUrl) {
        const PAGE_SUFFIX_GROUPS: [string, string][] = [
          ["official", "remix"],
          ["live", "acoustic"],
          ["new", "full"],
          ["album", "best"],
        ];
        const [s1, s2] = PAGE_SUFFIX_GROUPS[(pageNum - 2) % PAGE_SUFFIX_GROUPS.length];
        const merged: Track[] = [];
        const seenKeys = new Set<string>();
        const pushUnique = (tr: Track) => {
          const canonPage = (tr.pageUrl || "").split("?")[0].toLowerCase();
          if (seenKeys.has(tr.id) || (canonPage && seenKeys.has(canonPage))) return;
          seenKeys.add(tr.id);
          if (canonPage) seenKeys.add(canonPage);
          merged.push(tr);
        };

        if (targetSource === "all") {
          const settled = await Promise.allSettled([
            fetchProviderSmartBatch(`${effectiveQuery} ${s1}`, "apple", 16),
            fetchProviderSmartBatch(`${effectiveQuery} ${s1}`, "youtube", 24),
            fetchProviderSmartBatch(`${effectiveQuery} ${s2}`, "soundcloud", 24),
            fetchProviderSmartBatch(`${effectiveQuery} ${s1}`, "deezer", 12),
            fetchProviderSmartBatch(`${effectiveQuery} ${s2}`, "direct", 10),
            fetchProviderSmartBatch(`${effectiveQuery} ${s1}`, "spotify", 12),
          ]);
          for (const item of settled) {
            if (item.status === "rejected" && isBlockingAccessOrVersionErr(item.reason)) {
              throw item.reason;
            }
          }
          const buckets = [
            settled[0].status === "fulfilled" && Array.isArray(settled[0].value.results) ? settled[0].value.results : [],
            settled[1].status === "fulfilled" && Array.isArray(settled[1].value.results) ? settled[1].value.results : [],
            settled[2].status === "fulfilled" && Array.isArray(settled[2].value.results) ? settled[2].value.results : [],
            settled[3].status === "fulfilled" && Array.isArray(settled[3].value.results) ? settled[3].value.results : [],
            settled[4].status === "fulfilled" && Array.isArray(settled[4].value.results) ? settled[4].value.results : [],
            settled[5].status === "fulfilled" && Array.isArray(settled[5].value.results) ? normalizeExternalResults(settled[5].value.results, "spotify") : [],
          ];
          const maxLen = Math.max(...buckets.map((b) => b.length), 0);
          for (let i = 0; i < maxLen; i++) {
            for (const b of buckets) {
              if (b[i]) pushUnique(b[i]);
              if (merged.length >= limit) break;
            }
            if (merged.length >= limit) break;
          }
          if (merged.length === 0 && settled.every((s) => s.status === "rejected")) {
            const firstRejected = settled.find((s): s is PromiseRejectedResult => s.status === "rejected");
            if (firstRejected) throw firstRejected.reason;
          }
        } else {
          const batchFetcher = (qStr: string, lim: number) => fetchProviderSmartBatch(qStr, targetSource, lim);
          const settled = await Promise.allSettled([
            batchFetcher(`${effectiveQuery} ${s1}`, backendLimit),
            batchFetcher(`${effectiveQuery} ${s2}`, backendLimit),
          ]);
          for (const item of settled) {
            if (item.status === "rejected" && isBlockingAccessOrVersionErr(item.reason)) {
              throw item.reason;
            }
          }
          const b1 = settled[0].status === "fulfilled" && Array.isArray(settled[0].value.results) ? settled[0].value.results : [];
          const b2 = settled[1].status === "fulfilled" && Array.isArray(settled[1].value.results) ? settled[1].value.results : [];
          const maxLen = Math.max(b1.length, b2.length);
          for (let i = 0; i < maxLen; i++) {
            if (b1[i]) pushUnique(b1[i]);
            if (b2[i]) pushUnique(b2[i]);
            if (merged.length >= limit) break;
          }
          if (merged.length === 0 && settled.every((s) => s.status === "rejected")) {
            const firstRejected = settled.find((s): s is PromiseRejectedResult => s.status === "rejected");
            if (firstRejected) throw firstRejected.reason;
          }
        }

        const sanitized = normalizeExternalResults(merged);
        return {
          query: effectiveQuery,
          source,
          results: sanitized,
          total: sanitized.length,
        };
      }

      // Parallel multi-provider fan-out for "all" searches on native direct devices or when >20 results requested
      if (targetSource === "all" && !isSpotifyUrl && (useDirectYouTube || limit > 20)) {
        const externalCacheKey = `direct::all::${effectiveQuery.toLowerCase()}::${limit}`;
        const extCacheStore = (globalThis as unknown as {
          __sfExtSearchCache?: Map<string, { at: number; results: Track[] }>;
        });
        if (!extCacheStore.__sfExtSearchCache) {
          extCacheStore.__sfExtSearchCache = new Map();
        }
        const cachedEntry =
          useDirectYouTube && !options?.forceRefresh
            ? extCacheStore.__sfExtSearchCache.get(externalCacheKey)
            : undefined;
        if (cachedEntry && Date.now() - cachedEntry.at < 60_000 && cachedEntry.results.length > 0) {
          return {
            query: effectiveQuery,
            source: "all",
            results: cachedEntry.results,
            total: cachedEntry.results.length,
          };
        }

        const providerKeys: Array<"apple" | "youtube" | "soundcloud" | "deezer" | "direct" | "spotify"> = useDirectYouTube
          ? ["apple", "youtube", "soundcloud", "deezer", "direct"]
          : ["apple", "youtube", "soundcloud", "deezer", "direct", "spotify"];
        const providerLimits: Record<string, number> = {
          apple: Math.min(20, backendLimit),
          youtube: Math.min(32, Math.max(12, backendLimit)),
          soundcloud: Math.min(32, Math.max(12, backendLimit)),
          deezer: Math.min(16, backendLimit),
          direct: Math.min(12, backendLimit),
          spotify: Math.min(16, backendLimit),
        };

        const bucketMap = new Map<string, Track[]>();
        const errors: unknown[] = [];

        const interleaveBuckets = (): Track[] => {
          let spotifyBucket = bucketMap.get("spotify") || [];
          if (spotifyBucket.length === 0 && useDirectYouTube) {
            const apItems = bucketMap.get("apple") || [];
            const dzItems = bucketMap.get("deezer") || [];
            const synthSpot: Track[] = [];
            const seenSpot = new Set<string>();
            const maxSp = Math.max(apItems.length, dzItems.length);
            for (let i = 0; i < maxSp; i++) {
              const cands = [apItems[i], dzItems[i]];
              for (const item of cands) {
                if (!item) continue;
                const sk = `${(item.title || "").toLowerCase()}::${(item.artistName || "").toLowerCase()}`;
                if (seenSpot.has(sk)) continue;
                seenSpot.add(sk);
                synthSpot.push({
                  ...item,
                  source: "spotify",
                  album: "Spotify",
                  albumFa: "اسپاتیفای",
                  qualityLabel: "Spotify Studio",
                });
                if (synthSpot.length >= 16) break;
              }
              if (synthSpot.length >= 16) break;
            }
            if (synthSpot.length > 0) {
              spotifyBucket = normalizeExternalResults(synthSpot, "spotify");
            }
          }

          const buckets: Track[][] = [
            bucketMap.get("apple") || [],
            bucketMap.get("youtube") || [],
            bucketMap.get("soundcloud") || [],
            bucketMap.get("deezer") || [],
            bucketMap.get("direct") || [],
            spotifyBucket,
          ];

          const merged: Track[] = [];
          const seenKeys = new Set<string>();
          const pushUnique = (tr: Track) => {
            const canonPage = (tr.pageUrl || "").split("?")[0].toLowerCase();
            if (seenKeys.has(tr.id) || (canonPage && seenKeys.has(canonPage))) return;
            seenKeys.add(tr.id);
            if (canonPage) seenKeys.add(canonPage);
            merged.push(tr);
          };

          const maxLen = Math.max(...buckets.map((b) => b.length), 0);
          for (let i = 0; i < maxLen; i++) {
            for (const b of buckets) {
              if (b[i]) pushUnique(b[i]);
              if (merged.length >= limit) break;
            }
            if (merged.length >= limit) break;
          }
          return merged;
        };

        await new Promise<void>((resolveRace, rejectRace) => {
          let remaining = providerKeys.length;
          let resolved = false;
          let softTimer: ReturnType<typeof setTimeout> | null = null;
          let hardTimer: ReturnType<typeof setTimeout> | null = null;

          const finish = (err?: unknown) => {
            if (resolved) return;
            resolved = true;
            if (softTimer) clearTimeout(softTimer);
            if (hardTimer) clearTimeout(hardTimer);
            if (err) rejectRace(err);
            else resolveRace();
          };

          hardTimer = setTimeout(() => finish(), 6200);

          for (const key of providerKeys) {
            fetchProviderSmartBatch(effectiveQuery, key, providerLimits[key])
              .then((payload) => {
                if (resolved) return;
                const items = Array.isArray(payload?.results) ? payload.results : [];
                if (items.length > 0) {
                  bucketMap.set(
                    key,
                    key === "spotify" ? normalizeExternalResults(items, "spotify") : normalizeExternalResults(items),
                  );
                  const snapshot = interleaveBuckets().slice(0, limit);
                  if (snapshot.length > 0) {
                    try {
                      options?.onPartialResults?.(snapshot);
                    } catch {}
                    if (!softTimer) {
                      softTimer = setTimeout(() => finish(), 2100);
                    }
                  }
                }
              })
              .catch((err) => {
                if (isBlockingAccessOrVersionErr(err)) {
                  finish(err);
                  return;
                }
                errors.push(err);
              })
              .finally(() => {
                remaining -= 1;
                if (remaining <= 0) {
                  finish();
                }
              });
          }
        });

        const merged = interleaveBuckets();
        if (merged.length > 0) {
          const finalSlice = merged.slice(0, limit);
          if (useDirectYouTube) {
            if (extCacheStore.__sfExtSearchCache.size > 40) {
              extCacheStore.__sfExtSearchCache.clear();
            }
            extCacheStore.__sfExtSearchCache.set(externalCacheKey, { at: Date.now(), results: finalSlice });
          }
          res = {
            query: effectiveQuery,
            source: "all",
            results: finalSlice,
            total: finalSlice.length,
          };
        } else if (errors.length === providerKeys.length) {
          throw errors[0];
        }
      }

      if (!res) {
        res = await fetchProviderSmartBatch(effectiveQuery, targetSource, backendLimit);
      }

      // Fast secondary alias fallback for non-native web mode only (mobile must never use server search proxy)
      if (!useDirectYouTube && (!res?.results || res.results.length === 0) && targetSource !== "all") {
        try {
          const aliasMap: Record<string, string> = {
            soundcloud: `/api/mobile/v1/soundcloud/search?q=${encodeURIComponent(effectiveQuery)}&limit=${backendLimit}`,
            spotify: `/api/mobile/v1/spotify/search?q=${encodeURIComponent(effectiveQuery)}&limit=${backendLimit}`,
            apple: `/api/mobile/v1/apple/search?q=${encodeURIComponent(effectiveQuery)}&limit=${backendLimit}`,
            deezer: `/api/mobile/v1/deezer/search?q=${encodeURIComponent(effectiveQuery)}&limit=${backendLimit}`,
            direct: `/api/mobile/v1/direct/search?q=${encodeURIComponent(effectiveQuery)}&limit=${backendLimit}`,
            youtube: `/api/mobile/v1/youtube/search?q=${encodeURIComponent(effectiveQuery)}&limit=${backendLimit}`,
          };
          const aliasPath = aliasMap[targetSource] || aliasMap.youtube;
          const aliasRes = await apiFetch<ExternalSearchPayload>(aliasPath);
          if (aliasRes?.results && aliasRes.results.length > 0) {
            res = aliasRes;
          } else if (source === "spotify") {
            const ytFallbackRes = await apiFetch<ExternalSearchPayload>(
              `/api/mobile/v1/youtube/search?q=${encodeURIComponent(effectiveQuery)}&limit=${backendLimit}`,
            );
            if (ytFallbackRes?.results && ytFallbackRes.results.length > 0) {
              res = ytFallbackRes;
            }
          }
        } catch (aliasErr) {
          if (isBlockingAccessOrVersionErr(aliasErr)) {
            throw aliasErr;
          }
          // Keep original response unless auth/version gate rejected
        }
      }

      // Single best-effort enrichment pass only when a specific-provider search yields very few results (< 5)
      if (
        res?.results &&
        res.results.length > 0 &&
        res.results.length < 5 &&
        targetSource !== "all" &&
        !isSpotifyUrl &&
        limit >= 20 &&
        !/\b(?:music|remix)\b/i.test(effectiveQuery)
      ) {
        try {
          const enrichRes = await fetchProviderSmartBatch(`${effectiveQuery} music`, targetSource, 20);
          if (enrichRes?.results && enrichRes.results.length > 0) {
            const seenKeys = new Set<string>();
            for (const existing of res.results) {
              seenKeys.add(existing.id);
              const canon = (existing.pageUrl || "").split("?")[0].toLowerCase();
              if (canon) seenKeys.add(canon);
            }
            const combined = [...res.results];
            for (const candidate of enrichRes.results) {
              const canon = (candidate.pageUrl || "").split("?")[0].toLowerCase();
              if (seenKeys.has(candidate.id) || (canon && seenKeys.has(canon))) continue;
              seenKeys.add(candidate.id);
              if (canon) seenKeys.add(canon);
              combined.push(candidate);
              if (combined.length >= limit) break;
            }
            res = { ...res, results: combined, total: combined.length };
          }
        } catch {
          // Best-effort enrichment must never lose primary results
        }
      }

      if (res?.results && Array.isArray(res.results)) {
        const sanitizedResults = normalizeExternalResults(res.results);
        return { ...res, results: sanitizedResults, total: sanitizedResults.length };
      }
      if (res?.error) {
        return { query: q, source, results: [], total: 0, error: res.error };
      }
    } catch (err: unknown) {
      if (
        (err instanceof ApiError && (err.status === 426 || err.code === "APP_UPDATE_REQUIRED")) ||
        (err as { code?: string })?.code === "APP_UPDATE_REQUIRED" ||
        String(err).includes("APP_UPDATE_REQUIRED")
      ) {
        return {
          query: q,
          source,
          results: [],
          total: 0,
          error: err instanceof Error ? err.message : "به‌روزرسانی الزامی برنامه",
          code: "APP_UPDATE_REQUIRED",
        };
      }

      if (
        (err instanceof ApiError && (err.status === 403 || err.code === "GLOBAL_SEARCH_ACCESS_REQUIRED")) ||
        (err as { code?: string })?.code === "GLOBAL_SEARCH_ACCESS_REQUIRED" ||
        String(err).includes("GLOBAL_SEARCH_ACCESS_REQUIRED")
      ) {
        return {
          query: q,
          source,
          results: [],
          total: 0,
          error: err instanceof Error ? err.message : "دسترسی به جستجوی شبکه‌های جهانی نیازمند تایید مدیر است.",
          code: "GLOBAL_SEARCH_ACCESS_REQUIRED",
        };
      }

      // If user searched a specific external provider (youtube/soundcloud/spotify), do NOT pollute with local seed tracks!
      if (source !== "all") {
        return {
          query: q,
          source,
          results: [],
          total: 0,
          error: err instanceof Error ? err.message : "Failed to load external music streams",
        };
      }

      // Graceful offline fallback over bundled catalog for broad "all" searches
      const qLower = cleanQ.toLowerCase();
      const matches = filterSensitiveTracks(FALLBACK_TRACKS).filter(
        (t) =>
          t.title.toLowerCase().includes(qLower) ||
          t.titleFa?.toLowerCase().includes(qLower) ||
          t.artistName.toLowerCase().includes(qLower) ||
          t.artistNameFa?.toLowerCase().includes(qLower) ||
          t.album.toLowerCase().includes(qLower),
      );
      return {
        query: q,
        source: "offline-bundle",
        results: matches.slice(0, limit).map(normalizeTrack),
        total: matches.length,
      };
    }

    return {
      query: q,
      source,
      results: [],
      total: 0,
    };
  },
  async getTrack(id: string) {
    try {
      const res = await apiFetch<{ track: Track }>(`/api/mobile/v1/tracks/${encodeURIComponent(id)}`);
      if (res?.track) {
        return { track: normalizeTrack(res.track) };
      }
    } catch {
      // Fallback
    }

    // 1. Check in-memory external tracks cache
    const cachedExt = externalTracksCache.get(id);
    if (cachedExt) {
      if ((cachedExt.source === "spotify" || cachedExt.source === "apple" || cachedExt.source === "deezer") && (!cachedExt.pageUrl || !cachedExt.pageUrl.includes("youtube"))) {
        try {
          const resolved = await resolveSpotifyTrackStream(cachedExt);
          return { track: normalizeTrack(resolved) };
        } catch {
          return { track: normalizeTrack(cachedExt) };
        }
      }
      return { track: normalizeTrack(cachedExt) };
    }

    // 2. Check catalog cache
    const catalogTracks = getCachedCatalogTracks();
    const inCatalog = catalogTracks?.find((t) => t.id === id);
    if (inCatalog) {
      return { track: inCatalog };
    }

    // 3. Exact match in fallback seeds only when authorized
    if (getApiToken()) {
      const found = FALLBACK_TRACKS.find((t) => t.id === id);
      if (found) {
        return { track: normalizeTrack(found) };
      }
    }

    // 4. If ID is an external track (ext-..., youtube-..., soundcloud-..., spotify-..., or direct URL), reconstruct valid external track
    if (isExternalTrack(id)) {
      const synth = synthesizeExternalTrack(id);
      if (synth.source === "spotify" || synth.source === "apple" || synth.source === "deezer") {
        try {
          const resolved = await resolveSpotifyTrackStream(synth);
          return { track: resolved };
        } catch {
          return { track: synth };
        }
      }
      if (synth.source === "soundcloud") {
        try {
          const resolved = await resolveSoundCloudTrackStream(synth);
          return { track: resolved };
        } catch {
          return { track: synth };
        }
      }
      return { track: synth };
    }

    // If ID is not found anywhere, throw an explicit error so callers/UI know the track is missing instead of playing the wrong track
    throw new Error(`Track not found: ${id}`);
  },
  deleteTrack(id: string) {
    return apiFetch<{ deleted: boolean }>(`/api/tracks/${encodeURIComponent(id)}`, { method: "DELETE" });
  },
  recordPlay(id: string) {
    return apiFetch<{ playsCount: number }>(`/api/tracks/${encodeURIComponent(id)}/play`, { method: "POST" });
  },
  async toggleLike(id: string, metadata?: Partial<Track> | Record<string, unknown>) {
    const payload = metadata ? { trackId: id, ...metadata } : { trackId: id };
    const isOffline = typeof navigator !== "undefined" && navigator.onLine === false;

    if (isOffline) {
      const cached = getCachedUserSync();
      const currentLiked = cached?.likedTrackIds?.includes(id) ?? false;
      const willLike = !currentLiked;
      queueOfflineLike(id, willLike);
      const curCount = (metadata?.likesCount as number) ?? 0;
      return {
        liked: willLike,
        likesCount: willLike ? curCount + 1 : Math.max(0, curCount - 1),
      };
    }

    try {
      const res = await apiFetch<{ ok?: boolean; liked: boolean; likesCount: number; trackId?: string }>(
        "/api/mobile/v1/library/likes",
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
      );
      return { liked: res.liked, likesCount: res.likesCount };
    } catch (err: unknown) {
      if (err && typeof err === "object" && (err as { isOffline?: boolean }).isOffline) {
        const cached = getCachedUserSync();
        const currentLiked = cached?.likedTrackIds?.includes(id) ?? false;
        const willLike = !currentLiked;
        queueOfflineLike(id, willLike);
        const curCount = (metadata?.likesCount as number) ?? 0;
        return {
          liked: willLike,
          likesCount: willLike ? curCount + 1 : Math.max(0, curCount - 1),
        };
      }
      return apiFetch<{ liked: boolean; likesCount: number }>(`/api/tracks/${encodeURIComponent(id)}/like`, {
        method: "POST",
        body: metadata ? JSON.stringify(metadata) : undefined,
      });
    }
  },
  async unlikeTrack(trackId: string) {
    const isOffline = typeof navigator !== "undefined" && navigator.onLine === false;
    if (isOffline) {
      queueOfflineLike(trackId, false);
      return { ok: true, trackId, liked: false, likesCount: 0 };
    }
    try {
      return await apiFetch<{ ok: boolean; trackId: string; liked: boolean; likesCount: number }>(
        `/api/mobile/v1/library/likes/${encodeURIComponent(trackId)}`,
        { method: "DELETE" },
      );
    } catch (err: unknown) {
      if (err && typeof err === "object" && (err as { isOffline?: boolean }).isOffline) {
        queueOfflineLike(trackId, false);
        return { ok: true, trackId, liked: false, likesCount: 0 };
      }
      throw err;
    }
  },
  async getLikedTracks() {
    const res = await apiFetch<{ likedTrackIds: string[]; tracks: Track[]; total: number }>(
      "/api/mobile/v1/library/likes",
    );
    return {
      ...res,
      tracks: Array.isArray(res.tracks) ? res.tracks.map(normalizeTrack) : [],
    };
  },
  syncOfflineLikesBatch(payload: LibraryLikesBatchPayload) {
    return apiFetch<LibraryLikesBatchResponse>("/api/mobile/v1/library/likes/batch", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },
  getOfflineLicense(id: string) {
    return apiFetch<OfflineLicenseResponse>(`/api/mobile/v1/tracks/${encodeURIComponent(id)}/offline-license`);
  },
  verifyOfflineLicense(id: string, license: OfflineLicense) {
    return apiFetch<OfflineLicenseVerifyResponse>(
      `/api/mobile/v1/tracks/${encodeURIComponent(id)}/offline-license/verify`,
      {
        method: "POST",
        body: JSON.stringify(license),
      },
    );
  },
  async refreshStreamUrl(id: string, url?: string, title?: string, artist?: string) {
    let canonical = extractCanonicalExternalUrl(url, id);

    // If target is a Spotify, Apple Music, or Deezer track, resolve it cleanly first
    if (
      id.includes("spotify") ||
      id.includes("apple") ||
      id.includes("deezer") ||
      (canonical && /(?:spotify|music\.apple\.com|deezer\.com)/i.test(canonical))
    ) {
      try {
        const cached = externalTracksCache.get(id);
        const baseTrack = cached || synthesizeExternalTrack(id, { pageUrl: canonical || undefined });
        const resolved = await resolveSpotifyTrackStream(baseTrack);
        if (resolved.pageUrl && !/(?:spotify|music\.apple\.com|deezer\.com)/i.test(resolved.pageUrl)) {
          canonical = resolved.pageUrl;
        }
      } catch {}
    }

    return apiFetch<{ ok: boolean; streamUrl: string; audioUrl: string; canonicalUrl: string }>(
      "/api/external/refresh-stream",
      {
        method: "POST",
        body: JSON.stringify({ id, url: canonical || url, title, artist }),
      },
    );
  },
  toggleRepost(id: string) {
    return apiFetch<{ reposted: boolean; repostsCount: number }>(`/api/tracks/${encodeURIComponent(id)}/repost`, { method: "POST" });
  },
  async uploadTrack(formData: FormData) {
    const res = await apiFetch<{ track: Track }>("/api/tracks", { method: "POST", body: formData });
    return { track: normalizeTrack(res.track) };
  },
  async getLyrics(id: string) {
    try {
      const res = await apiFetch<{
        trackId: string;
        source: string;
        lrcContent: string;
        lyricsOffsetMs?: number;
        lines: LyricLine[];
      }>(`/api/tracks/${encodeURIComponent(id)}/lyrics`);
      if (res) {
        let lines = Array.isArray(res.lines) ? res.lines : [];
        if (lines.length === 0 && res.lrcContent) {
          lines = parseLrc(res.lrcContent);
        }
        if (lines.length > 0) {
          return {
            ...res,
            lines,
            lyricsOffsetMs: res.lyricsOffsetMs ?? 0,
          };
        }
      }
    } catch {
      // Offline fallback
    }
    return getFallbackLyrics(id);
  },
  updateLyricsOffset(id: string, offsetMs: number) {
    return apiFetch<{
      trackId: string;
      lyricsOffsetMs: number;
      lines: LyricLine[];
    }>(`/api/tracks/${encodeURIComponent(id)}/lyrics/offset`, {
      method: "POST",
      body: JSON.stringify({ offsetMs }),
    });
  },
  async getLyricsSources(
    id: string,
    query?: {
      queryTitle?: string;
      queryArtist?: string;
      durationSec?: number;
      preferredSource?: string;
    },
  ) {
    const isExternal = id.startsWith("ext-") || id.startsWith("local-");
    const ytIdMatch = id.match(/^(?:ext-youtube-|yt-)([a-zA-Z0-9_-]{11})$/);
    const videoId = ytIdMatch ? ytIdMatch[1] : undefined;

    const [backendSettled, directSettled] = await Promise.allSettled([
      !isExternal && !query?.queryTitle
        ? apiFetch<{
            trackId: string;
            currentSource: string;
            lyricsOffsetMs: number;
            sources: LyricsSourceCandidate[];
          }>(`/api/tracks/${encodeURIComponent(id)}/lyrics/sources`)
        : Promise.resolve(null),
      query?.queryTitle
        ? searchAllLyricsSourcesDirectly({
            title: query.queryTitle,
            artist: query.queryArtist,
            durationSec: query.durationSec,
            videoId,
            preferredSource: query.preferredSource,
          })
        : Promise.resolve([]),
    ]);

    const backendPayload = backendSettled.status === "fulfilled" ? backendSettled.value : null;
    const directCandidates = directSettled.status === "fulfilled" ? directSettled.value : [];

    const combined: LyricsSourceCandidate[] = [];
    const seen = new Set<string>();
    const addCandidate = (cand: LyricsSourceCandidate) => {
      const k = `${cand.source}::${cand.lineCount}::${(cand.lrcContent || "").slice(0, 40)}`;
      if (seen.has(k)) return;
      seen.add(k);
      combined.push(cand);
    };

    for (const c of directCandidates) addCandidate(c);
    for (const c of backendPayload?.sources ?? []) addCandidate(c);

    combined.sort((a, b) => {
      if (a.isSynced !== b.isSynced) return a.isSynced ? -1 : 1;
      return b.lineCount - a.lineCount;
    });

    return {
      trackId: id,
      currentSource: backendPayload?.currentSource || combined[0]?.source || "none",
      lyricsOffsetMs: backendPayload?.lyricsOffsetMs ?? 0,
      sources: combined,
    };
  },
  applyLyricsSource(id: string, source: string, lrcContent: string) {
    return apiFetch<{
      trackId: string;
      source: string;
      lrcContent: string;
      lyricsOffsetMs: number;
      lines: LyricLine[];
    }>(`/api/tracks/${encodeURIComponent(id)}/lyrics/apply-source`, {
      method: "POST",
      body: JSON.stringify({ source, lrcContent }),
    });
  },
  saveLyrics(id: string, lrcContent: string, source: "manual" | "lrclib" | "auto-synced" = "manual") {
    return apiFetch<{ trackId: string; source: string; lrcContent: string; lines: LyricLine[] }>(
      `/api/tracks/${encodeURIComponent(id)}/lyrics`,
      { method: "PUT", body: JSON.stringify({ lrcContent, source }) },
    );
  },
  async autoFetchLyrics(
    id: string,
    params?: {
      queryTitle?: string;
      queryArtist?: string;
      forceRefresh?: boolean;
      durationSec?: number;
      preferredSource?: string;
    },
  ) {
    const rawTitle = (params?.queryTitle || "").trim();
    const rawArtist = (params?.queryArtist || "").trim();
    const { title: cleanTitle, artist: cleanArtist } = extractCleanTitleAndArtist(rawTitle, rawArtist);

    // If query has no meaningful title, return empty result to avoid showing random mismatched tracks
    if (!cleanTitle && !id.startsWith("track-")) {
      return {
        found: false,
        source: "none",
        lrcContent: "",
        lines: [] as LyricLine[],
      };
    }

    // When user explicitly selects a non-default provider (e.g. KuGou, NetEase 163, BetterLyrics, LyricsPlus, YouTube),
    // search directly across native/multi-source providers first so it never restricts to LRCLIB-only.
    const preferred = (params?.preferredSource || "all").trim().toLowerCase();
    if (preferred && preferred !== "all" && cleanTitle) {
      try {
        const ytIdMatch = id.match(/^(?:ext-youtube-|yt-)([a-zA-Z0-9_-]{11})$/);
        const videoId = ytIdMatch ? ytIdMatch[1] : undefined;
        const hits = await searchAllLyricsSourcesDirectly({
          title: cleanTitle,
          artist: cleanArtist,
          durationSec: params?.durationSec,
          videoId,
          preferredSource: preferred,
        });
        if (hits.length > 0) {
          const best = hits[0];
          return {
            found: true,
            source: best.source,
            lrcContent: best.lrcContent,
            lines: parseLrc(best.lrcContent),
            providerTrackName: best.providerTrackName,
            providerArtistName: best.providerArtistName,
          };
        }
      } catch {}
    }

    // Direct 8-source native lyrics cascade runs FIRST on Android so tracks never wait on backend misses/timeouts
    const ytIdMatch = id.match(/^(?:ext-youtube-|yt-)([a-zA-Z0-9_-]{11})$/);
    const videoId = ytIdMatch ? ytIdMatch[1] : undefined;
    const isNativeAndroid =
      typeof window !== "undefined" &&
      Boolean((window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.());

    if (isNativeAndroid && cleanTitle) {
      try {
        const directFirst = await fetchMultiSourceLyricsDirectly(
          cleanTitle,
          cleanArtist,
          params?.durationSec,
          videoId,
          params?.forceRefresh,
        );
        if (directFirst && directFirst.found && directFirst.lines.length > 0) {
          return directFirst;
        }
      } catch {}
    }

    try {
      const res = await apiFetch<{
        found: boolean;
        source: string;
        lrcContent: string;
        lines: LyricLine[];
        providerTrackName?: string;
        providerArtistName?: string;
      }>(`/api/tracks/${encodeURIComponent(id)}/lyrics/auto-fetch`, {
        method: "POST",
        body: JSON.stringify({
          ...params,
          queryTitle: cleanTitle || params?.queryTitle,
          queryArtist: cleanArtist || params?.queryArtist,
        }),
      });

      if (res && res.found && res.lines && res.lines.length > 0) {
        // If provider returned a track name and we have a clean title, verify similarity
        if (cleanTitle && res.providerTrackName) {
          const sim = calculateTitleSimilarity(cleanTitle, res.providerTrackName);
          if (sim < 0.4) {
            // Mismatched track lyrics from different song by same artist! Discard!
            return {
              found: false,
              source: "none",
              lrcContent: "",
              lines: [] as LyricLine[],
            };
          }
        }
        return res;
      }
    } catch {
      // Backend unavailable or error
    }

    // Direct multi-source lyrics cascade fallback (web or when native wasn't checked first)
    if (!isNativeAndroid && cleanTitle) {
      try {
        const direct = await fetchMultiSourceLyricsDirectly(
          cleanTitle,
          cleanArtist,
          params?.durationSec,
          videoId,
          params?.forceRefresh,
        );
        if (direct && direct.found && direct.lines.length > 0) {
          return direct;
        }
      } catch {}
    }

    return {
      found: false,
      source: "none",
      lrcContent: "",
      lines: [] as LyricLine[],
    };
  },
  autoSyncPlainLyrics(plainLyrics: string, durationSec: number, title?: string, artist?: string) {
    return apiFetch<{ lrcContent: string; lines: LyricLine[] }>("/api/lyrics/auto-sync", {
      method: "POST",
      body: JSON.stringify({ plainLyrics, durationSec, title, artist }),
    });
  },
  async getComments(trackId: string) {
    try {
      const res = await apiFetch<{ comments: TrackComment[] }>(`/api/tracks/${encodeURIComponent(trackId)}/comments`);
      return res;
    } catch {
      return { comments: [] as TrackComment[] };
    }
  },
  addComment(trackId: string, body: string, timestampSec: number) {
    return apiFetch<{ comment: TrackComment }>(`/api/tracks/${encodeURIComponent(trackId)}/comments`, {
      method: "POST",
      body: JSON.stringify({ body, timestampSec }),
    });
  },
  async getPlaylists(mine = false): Promise<{
    playlists: Playlist[];
    archiveLocked?: boolean;
    archiveReason?: string;
    globalArchiveEnabled?: boolean;
  }> {
    if (!getApiToken()) {
      return { playlists: [], archiveLocked: true, archiveReason: "auth_required" };
    }
    try {
      const suffix = mine ? "" : "?all=true";
      const res = await apiFetch<{
        playlists: Playlist[];
        archiveLocked?: boolean;
        archiveReason?: string;
        globalArchiveEnabled?: boolean;
      }>(`/api/mobile/v1/playlists${suffix}`);
      if (res?.playlists && Array.isArray(res.playlists)) {
        const normalized = res.playlists.map(normalizePlaylist);
        if (res.archiveLocked && !mine) {
          memoryCatalogCache.delete("playlists");
          if (typeof window !== "undefined") {
            try { window.localStorage.removeItem(`${CATALOG_CACHE_PREFIX}playlists`); } catch {}
          }
        } else if (!mine && normalized.length > 0) {
          writeCatalogCache("playlists", normalized);
        }
        return {
          playlists: normalized,
          archiveLocked: Boolean(res.archiveLocked),
          archiveReason: res.archiveReason,
          globalArchiveEnabled: res.globalArchiveEnabled,
        };
      }
    } catch {
      // Offline fallback (authenticated only)
    }
    const cachedPlaylists = !mine ? getCachedCatalogPlaylists() : null;
    if (cachedPlaylists) {
      return { playlists: cachedPlaylists };
    }
    return { playlists: [], archiveLocked: true, archiveReason: "offline" };
  },
  async getPlaylist(id: string) {
    const res = await apiFetch<{ playlist: Playlist; tracks: Track[] }>(`/api/mobile/v1/playlists/${encodeURIComponent(id)}`);
    if (res?.playlist) {
      return {
        playlist: normalizePlaylist(res.playlist),
        tracks: Array.isArray(res.tracks) ? res.tracks.map(normalizeTrack) : [],
      };
    }
    throw new Error(`Playlist not found: ${id}`);
  },
  createPlaylist(payload: PlaylistCreatePayload) {
    return apiFetch<{ playlist: Playlist }>("/api/mobile/v1/playlists", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },
  updatePlaylist(id: string, payload: PlaylistUpdatePayload) {
    return apiFetch<{ ok: boolean; id: string; title: string; titleFa: string }>(
      `/api/mobile/v1/playlists/${encodeURIComponent(id)}`,
      {
        method: "PUT",
        body: JSON.stringify(payload),
      },
    );
  },
  addTrackToPlaylist(
    playlistId: string,
    trackId: string,
    trackMeta?: Partial<Pick<Track, "title" | "artistName" | "durationSec" | "coverUrl" | "pageUrl" | "source" | "album">>,
  ) {
    return apiFetch<{ ok: boolean; playlistId: string; trackId: string }>(
      `/api/mobile/v1/playlists/${encodeURIComponent(playlistId)}/tracks`,
      {
        method: "POST",
        body: JSON.stringify({ trackId, ...(trackMeta || {}) }),
      },
    );
  },
  getCustomPlaylistsBackup() {
    return apiFetch<{ ok: boolean; playlists: unknown[]; updatedAt: string | null }>(
      "/api/mobile/v1/playlists/custom-backup",
    );
  },
  saveCustomPlaylistsBackup(playlists: unknown[]) {
    return apiFetch<{ ok: boolean; count: number; updatedAt: string }>(
      "/api/mobile/v1/playlists/custom-backup",
      {
        method: "PUT",
        body: JSON.stringify({ playlists }),
      },
    );
  },
  async searchExternalPlaylists(
    query: string,
    source: "all" | "youtube" | "soundcloud" | "spotify" | "deezer" | "apple" = "all",
    limit = 20,
  ): Promise<{ results: ExternalPlaylistSearchItem[] }> {
    const cleanQ = (query || "").trim();
    if (cleanQ.length < 2) return { results: [] };

    if (isYouTubeDirectAvailable()) {
      const nativeResults = await searchPlaylistsDirect(cleanQ, source, limit);
      if (nativeResults && nativeResults.length > 0) {
        return { results: nativeResults };
      }
      if (source === "deezer" || source === "all") {
        try {
          const res = await CapacitorHttp.get({
            url: `https://api.deezer.com/search/playlist?q=${encodeURIComponent(cleanQ)}&limit=${limit}`,
            responseType: "json",
            connectTimeout: 5000,
            readTimeout: 7000,
          });
          const rows = res.data?.data;
          if (res.status === 200 && Array.isArray(rows) && rows.length > 0) {
            return {
              results: rows
                .filter((p) => Number.isSafeInteger(p?.id) && p?.title)
                .map((p) => ({
                  id: `ext-pl-deezer-${p.id}`,
                  title: String(p.title),
                  creator: String(p.user?.name || "Deezer"),
                  coverUrl: String(p.picture_big || p.picture_medium || ""),
                  trackCount: Number(p.nb_tracks || 0),
                  pageUrl: String(p.link || `https://www.deezer.com/playlist/${p.id}`),
                  source: "deezer" as const,
                })),
            };
          }
        } catch {}
      }
      return { results: nativeResults || [] };
    }

    // Web fallback: Deezer public playlist search when available
    try {
      const res = await CapacitorHttp.get({
        url: `https://api.deezer.com/search/playlist?q=${encodeURIComponent(cleanQ)}&limit=${limit}`,
        responseType: "json",
        connectTimeout: 5000,
        readTimeout: 7000,
      });
      const rows = res.data?.data;
      if (res.status === 200 && Array.isArray(rows)) {
        return {
          results: rows
            .filter((p) => Number.isSafeInteger(p?.id) && p?.title)
            .map((p) => ({
              id: `ext-pl-deezer-${p.id}`,
              title: String(p.title),
              creator: String(p.user?.name || "Deezer"),
              coverUrl: String(p.picture_big || p.picture_medium || ""),
              trackCount: Number(p.nb_tracks || 0),
              pageUrl: String(p.link || `https://www.deezer.com/playlist/${p.id}`),
              source: "deezer" as const,
            })),
        };
      }
    } catch {}
    return { results: [] };
  },
  async fetchExternalPlaylist(
    url: string,
    options?: { limit?: number; forceRefresh?: boolean },
  ): Promise<ExternalPlaylistResponse> {
    const cleanUrl = url.trim();
    const useNativeAudio = isNativeAudioAvailable();
    const detected = detectExternalMediaLink(cleanUrl);

    if (detected && isYouTubeDirectAvailable()) {
      if (hasPersistedGlobalAccess()) {
        void verifyGlobalSearchAccessFromServer(() => api.me(), false).catch(() => {});
      } else {
        try {
          const allowed = await Promise.race<boolean | "timeout">([
            verifyGlobalSearchAccessFromServer(() => api.me(), false),
            new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 2200)),
          ]);
          if (allowed === false) {
            throw new ApiError("دسترسی به بخش پخش جهانی نیازمند تایید مدیر است.", 403, "GLOBAL_SEARCH_ACCESS_REQUIRED");
          }
        } catch (permErr) {
          if (permErr instanceof ApiError && (permErr.status === 403 || permErr.status === 426)) {
            throw permErr;
          }
        }
      }
    }

    if (isYouTubeDirectAvailable() && !/[?&]list=/i.test(cleanUrl)) {
      const ytId = extractYouTubeIdClient(cleanUrl);
      if (ytId) {
        const direct = await resolveYouTubeStreamDirect(ytId, options?.forceRefresh === true);
        if (direct && direct.title) {
          const track = normalizeTrack(
            normalizeYouTubeDirectItemToTrack({
              id: `ext-youtube-${ytId}`,
              videoId: ytId,
              title: direct.title,
              artistName: direct.artist || "YouTube",
              durationSec: direct.durationSec || 180,
              coverUrl: direct.coverUrl || `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`,
              pageUrl: `https://www.youtube.com/watch?v=${ytId}`,
              source: "youtube",
            }),
          );
          const safeTracks = filterSensitiveTracks([track]);
          safeTracks.forEach((tr) => externalTracksCache.set(tr.id, tr));
          return {
            playlist: {
              id: `ext-pl-youtube-${ytId}`,
              title: safeTracks[0]?.title || direct.title,
              titleFa: safeTracks[0]?.title || direct.title,
              description: safeTracks[0]?.artistName || direct.artist || "YouTube",
              descriptionFa: safeTracks[0]?.artistName || direct.artist || "یوتیوب",
              creator: safeTracks[0]?.artistName || direct.artist || "YouTube",
              coverUrl: safeTracks[0]?.coverUrl || `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`,
              coverUrls: safeTracks[0]?.coverUrl ? [safeTracks[0].coverUrl] : [],
              accentColor: "#EF4444",
              source: "youtube",
              sourceUrl: `https://www.youtube.com/watch?v=${ytId}`,
              trackCount: safeTracks.length,
            },
            tracks: safeTracks,
            total: safeTracks.length,
          };
        }
      }
    }

    // Native fast-path for YouTube playlists (?list=...)
    if (detected?.source === "youtube" && isYouTubeDirectAvailable() && /[?&]list=/i.test(cleanUrl)) {
      const listMatch = cleanUrl.match(/[?&]list=([a-zA-Z0-9_-]{8,})/i);
      if (listMatch?.[1]) {
        const ytPl = await resolveYouTubePlaylistDirect(listMatch[1]);
        if (ytPl && ytPl.tracks.length > 0) {
          const safeTracks = filterSensitiveTracks(
            ytPl.tracks.map((tr) => normalizeTrack(normalizeYouTubeDirectItemToTrack(tr))),
          );
          safeTracks.forEach((tr) => externalTracksCache.set(tr.id, tr));
          const covers = Array.from(new Set(safeTracks.map((t) => resolveMediaUrl(t.coverUrl)).filter(Boolean))).slice(0, 4);
          return {
            playlist: {
              id: ytPl.playlist.id,
              title: ytPl.playlist.title,
              titleFa: ytPl.playlist.title,
              description: ytPl.playlist.creator,
              descriptionFa: ytPl.playlist.creator,
              creator: ytPl.playlist.creator,
              source: "youtube",
              sourceUrl: ytPl.playlist.sourceUrl,
              coverUrl: resolveMediaUrl(ytPl.playlist.coverUrl || covers[0] || ""),
              coverUrls: covers,
              accentColor: "#EF4444",
              trackCount: safeTracks.length,
            },
            tracks: safeTracks,
            total: safeTracks.length,
          };
        }
      }
    }

    // Native fast-path for Deezer playlists / albums via CapacitorHttp
    if (detected?.source === "deezer" && isYouTubeDirectAvailable()) {
      const dzMatch = detected.normalizedUrl.match(/deezer\.com\/(playlist|album)\/(\d+)/i);
      if (dzMatch?.[1] && dzMatch?.[2]) {
        try {
          const dzKind = dzMatch[1].toLowerCase();
          const dzId = dzMatch[2];
          const res = await CapacitorHttp.get({
            url: `https://api.deezer.com/${dzKind}/${dzId}`,
            responseType: "json",
            connectTimeout: 6000,
            readTimeout: 9000,
          });
          const data = res.data;
          const rows = data?.tracks?.data;
          if (res.status === 200 && Array.isArray(rows) && rows.length > 0) {
            const albumCover = String(data?.cover_big || data?.cover_medium || data?.picture_big || data?.picture_medium || "");
            const mapped = rows
              .filter((r) => Number.isSafeInteger(r?.id) && r?.title && (r?.artist?.name || data?.artist?.name))
              .slice(0, options?.limit ?? 80)
              .map((r) =>
                normalizeTrack(
                  synthesizeExternalTrack(`ext-deezer-${r.id}`, {
                    source: "deezer",
                    title: String(r.title),
                    artistName: String(r.artist?.name || data?.artist?.name || "Deezer"),
                    album: String(r.album?.title || data?.title || "Deezer"),
                    albumFa: String(r.album?.title || data?.title || "دیزر"),
                    coverUrl: String(r.album?.cover_big || r.album?.cover_medium || albumCover),
                    durationSec: Number(r.duration || 180),
                    pageUrl: String(r.link || `https://www.deezer.com/track/${r.id}`),
                    explicit: Boolean(r.explicit_lyrics),
                  }),
                ),
              );
            const safeTracks = filterSensitiveTracks(mapped);
            safeTracks.forEach((tr) => externalTracksCache.set(tr.id, tr));
            const covers = Array.from(new Set(safeTracks.map((t) => resolveMediaUrl(t.coverUrl)).filter(Boolean))).slice(0, 4);
            const mainCover = resolveMediaUrl(albumCover || covers[0] || "");
            return {
              playlist: {
                id: `ext-pl-deezer-${dzId}`,
                title: String(data?.title || "Deezer Playlist"),
                titleFa: String(data?.title || "پلی‌لیست دیزر"),
                description: String(data?.creator?.name || data?.artist?.name || "Deezer"),
                descriptionFa: String(data?.creator?.name || data?.artist?.name || "دیزر"),
                creator: String(data?.creator?.name || data?.artist?.name || "Deezer"),
                source: "deezer",
                sourceUrl: detected.normalizedUrl,
                coverUrl: mainCover,
                coverUrls: mainCover ? [mainCover, ...covers.filter((c) => c !== mainCover)].slice(0, 4) : covers,
                accentColor: "#A855F7",
                trackCount: safeTracks.length,
              },
              tracks: safeTracks,
              total: safeTracks.length,
            };
          }
        } catch {}
      }
    }

    // Native on-device resolution for SoundCloud track/playlist/short links
    if (detected?.source === "soundcloud" && isYouTubeDirectAvailable()) {
      const scResolved = await resolveSoundCloudLinkDirect(detected.normalizedUrl);
      if (scResolved && scResolved.tracks.length > 0) {
        const safeTracks = filterSensitiveTracks(scResolved.tracks.map(normalizeTrack));
        safeTracks.forEach((tr) => externalTracksCache.set(tr.id, tr));
        const covers = safeTracks.map((t) => resolveMediaUrl(t.coverUrl)).filter(Boolean).slice(0, 4);
        return {
          playlist: {
            id: scResolved.playlist.id,
            title: scResolved.playlist.title,
            titleFa: scResolved.playlist.title,
            description: scResolved.playlist.creator,
            descriptionFa: scResolved.playlist.creator,
            creator: scResolved.playlist.creator,
            source: "soundcloud",
            sourceUrl: scResolved.playlist.sourceUrl,
            coverUrl: resolveMediaUrl(scResolved.playlist.coverUrl || covers[0] || ""),
            coverUrls: covers,
            accentColor: "#F97316",
            trackCount: safeTracks.length,
          },
          tracks: safeTracks,
          total: safeTracks.length,
        };
      }
    }

    // Native & iTunes CORS resolution for Apple Music (song / album / playlist) and native Spotify fast-path
    if (detected?.source === "apple" || (detected?.source === "spotify" && isYouTubeDirectAvailable())) {
      const resolvedLink = await resolveExternalLinkNative(detected.normalizedUrl);
      if (resolvedLink && resolvedLink.tracks.length > 0) {
        const isApple = resolvedLink.playlist.source === "apple";
        const accent = isApple ? "#FA243C" : "#1DB954";
        const mapped = resolvedLink.tracks.map((tr, idx) =>
          normalizeTrack({
            id: tr.id || `ext-${resolvedLink.playlist.source}-${idx}`,
            title: tr.title,
            titleFa: tr.title,
            artistId: `ext-artist-${resolvedLink.playlist.source}`,
            artistName: tr.artistName,
            artistNameFa: tr.artistName,
            artistAvatarColor: accent,
            album: tr.album || resolvedLink.playlist.title,
            albumFa: tr.album || resolvedLink.playlist.title,
            genre: isApple ? "Apple Music" : "Spotify",
            mood: "Energetic",
            durationSec: tr.durationSec || 180,
            accentColor: accent,
            waveform: [],
            hasLyrics: false,
            lyricsSource: "none",
            playsCount: 0,
            likesCount: 0,
            repostsCount: 0,
            likedByMe: false,
            repostedByMe: false,
            audioUrl: `/api/stream/external?url=${encodeURIComponent(tr.pageUrl || detected.normalizedUrl)}&id=${encodeURIComponent(tr.id)}&title=${encodeURIComponent(tr.title)}&artist=${encodeURIComponent(tr.artistName)}`,
            coverUrl: tr.coverUrl || resolvedLink.playlist.coverUrl || "",
            pageUrl: tr.pageUrl || detected.normalizedUrl,
            releaseDate: tr.releaseDate,
            isExplicit: tr.explicit,
            explicit: tr.explicit,
            source: resolvedLink.playlist.source,
            qualityLabel: isApple ? "Apple Music HQ" : "Spotify High",
          }),
        );
        const safeTracks = filterSensitiveTracks(mapped);
        safeTracks.forEach((tr) => externalTracksCache.set(tr.id, tr));
        const covers = Array.from(new Set(safeTracks.map((t) => resolveMediaUrl(t.coverUrl)).filter(Boolean))).slice(0, 4);
        const mainCover = resolveMediaUrl(resolvedLink.playlist.coverUrl || covers[0] || "");
        return {
          playlist: {
            id: resolvedLink.playlist.id,
            title: resolvedLink.playlist.title,
            titleFa: resolvedLink.playlist.title,
            description: resolvedLink.playlist.creator,
            descriptionFa: resolvedLink.playlist.creator,
            creator: resolvedLink.playlist.creator,
            source: resolvedLink.playlist.source,
            sourceUrl: resolvedLink.playlist.sourceUrl,
            coverUrl: mainCover,
            coverUrls: mainCover ? [mainCover, ...covers.filter((c) => c !== mainCover)].slice(0, 4) : covers,
            accentColor: accent,
            trackCount: safeTracks.length,
          },
          tracks: safeTracks,
          total: safeTracks.length,
        };
      }
      if (detected.source === "apple") {
        throw new ApiError("اطلاعات این لینک اپل موزیک قابل دریافت نبود؛ لینک آهنگ، آلبوم یا پلی‌لیست عمومی را بررسی کنید.", 404);
      }
    }

    const res = await apiFetch<ExternalPlaylistResponse>("/api/external/playlist", {
      method: "POST",
      body: JSON.stringify({
        url: cleanUrl,
        limit: options?.limit ?? 80,
        forceRefresh: options?.forceRefresh === true,
      }),
    });
    const normalizedTracks = filterSensitiveTracks((res.tracks || []).map(normalizeTrack)).map((tr) => {
      const next = { ...tr };
      if (next.audioUrl && next.audioUrl.includes("/api/stream/external")) {
        if (useNativeAudio) {
          next.audioUrl = next.audioUrl
            .replace(/([?&])fastStart=[^&]*&?/gi, "$1")
            .replace(/[?&]$/, "")
            .replace(/\?&/, "?");
        } else if (!next.audioUrl.includes("fastStart=")) {
          next.audioUrl = `${next.audioUrl}${next.audioUrl.includes("?") ? "&" : "?"}fastStart=true`;
        }
      }
      externalTracksCache.set(next.id, next);
      return next;
    });
    return {
      ...res,
      playlist: {
        ...res.playlist,
        coverUrl: resolveMediaUrl(res.playlist.coverUrl || normalizedTracks[0]?.coverUrl || ""),
        coverUrls: (res.playlist.coverUrls || []).map((c) => resolveMediaUrl(c)).filter(Boolean),
        trackCount: normalizedTracks.length,
      },
      tracks: normalizedTracks,
      total: normalizedTracks.length,
    };
  },
  importExternalPlaylist(payload: {
    title: string;
    titleFa?: string;
    description?: string;
    descriptionFa?: string;
    accentColor?: string;
    sourceUrl?: string;
    tracks: Track[];
  }) {
    return apiFetch<{ ok: boolean; playlist: Playlist; savedTrackCount: number }>(
      "/api/mobile/v1/external/playlist/import",
      {
        method: "POST",
        body: JSON.stringify({
          title: payload.title,
          titleFa: payload.titleFa || payload.title,
          description: payload.description || "",
          descriptionFa: payload.descriptionFa || payload.description || "",
          accentColor: payload.accentColor || "#4F46E5",
          sourceUrl: payload.sourceUrl || "",
          tracks: payload.tracks.slice(0, 120).map((t) => ({
            id: t.id,
            title: t.title,
            artistName: t.artistName,
            durationSec: t.durationSec,
            coverUrl: t.coverUrl,
            pageUrl: t.pageUrl,
            source: t.source,
            album: t.album,
          })),
        }),
      },
    );
  },
  removeTrackFromPlaylist(playlistId: string, trackId: string) {
    return apiFetch<{ ok: boolean; playlistId: string; trackId: string }>(
      `/api/mobile/v1/playlists/${encodeURIComponent(playlistId)}/tracks/${encodeURIComponent(trackId)}`,
      { method: "DELETE" },
    );
  },
  reorderPlaylistTracks(playlistId: string, trackIds: PlaylistTracksReorderPayload["trackIds"]) {
    return apiFetch<{ ok: boolean; playlistId: string; totalReordered: number }>(
      `/api/mobile/v1/playlists/${encodeURIComponent(playlistId)}/tracks/reorder`,
      {
        method: "PUT",
        body: JSON.stringify({ trackIds }),
      },
    );
  },
  deletePlaylist(id: string) {
    return apiFetch<{ ok: boolean; deleted: boolean; id: string }>(
      `/api/mobile/v1/playlists/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    );
  },
  async getArtists() {
    try {
      const res = await apiFetch<{ artists: Artist[] }>("/api/artists");
      if (res?.artists && Array.isArray(res.artists)) {
        if (res.artists.length > 0) {
          writeCatalogCache("artists", res.artists);
        }
        return { artists: res.artists };
      }
    } catch {
      // Offline fallback
    }
    const cachedArtists = getCachedCatalogArtists();
    if (cachedArtists) {
      return { artists: cachedArtists };
    }
    return { artists: FALLBACK_ARTISTS };
  },
  async getArtist(id: string) {
    try {
      const res = await apiFetch<{ artist: Artist; tracks: Track[] }>(`/api/artists/${encodeURIComponent(id)}`);
      if (res?.artist) {
        return { artist: res.artist, tracks: res.tracks.map(normalizeTrack) };
      }
    } catch {
      // Fallback
    }
    const artist = FALLBACK_ARTISTS.find((a) => a.id === id) || FALLBACK_ARTISTS[0];
    const tracks = FALLBACK_TRACKS.filter((t) => t.artistId === artist.id);
    return {
      artist,
      tracks: (tracks.length > 0 ? tracks : FALLBACK_TRACKS.slice(0, 3)).map(normalizeTrack),
    };
  },
  toggleFollowArtist(id: string) {
    return apiFetch<{ followed: boolean; followersCount: number }>(`/api/artists/${encodeURIComponent(id)}/follow`, {
      method: "POST",
    });
  },
  async getHistory() {
    try {
      const res = await apiFetch<{ tracks: Track[] }>("/api/history");
      return { tracks: restoreHistoryMetadata(res?.tracks ?? []).map(normalizeTrack) };
    } catch {
      return { tracks: [] as Track[] };
    }
  },
  async me() {
    const hasToken = Boolean(getApiToken() || (await getApiTokenAsync()) || getRefreshToken() || (await getRefreshTokenAsync()));
    if (!hasToken) {
      return { user: null };
    }
    return apiFetch<{ user: User | null }>("/api/mobile/v1/auth/me");
  },
  login(identifier: string, password: string) {
    return apiFetch<AuthResponse>("/api/mobile/v1/auth/login", {
      method: "POST",
      body: JSON.stringify({ identifier, password }),
    });
  },
  register(payload: { username: string; email: string; displayName: string; displayNameFa?: string; password: string }) {
    return apiFetch<AuthResponse>("/api/mobile/v1/auth/register", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },
  refresh(refreshTokenValue: string) {
    return apiFetch<TokenRefreshResponse>("/api/mobile/v1/auth/refresh", {
      method: "POST",
      body: JSON.stringify({ refreshToken: refreshTokenValue }),
    });
  },
  logout() {
    return apiFetch<{ ok: boolean }>("/api/mobile/v1/auth/logout", { method: "POST" });
  },
  adminExternalSearch(q: string, source: ExternalMusicSource = "all", limit = 20) {
    const sp = new URLSearchParams({ q, source, limit: String(limit) });
    return apiFetch<{
      query: string;
      source: ExternalMusicSource;
      results: ExternalTrackCandidate[];
      errors: Record<string, string>;
    }>(`/api/admin/external-search?${sp.toString()}`);
  },
  adminExternalResolve(url: string) {
    return apiFetch<{
      audioUrl: string | null;
      coverUrl: string | null;
      title?: string;
      artistName?: string;
      qualityLabel?: string;
    }>(`/api/admin/external-resolve?url=${encodeURIComponent(url)}`);
  },
  adminImportTrack(payload: {
    title: string;
    titleFa?: string;
    artistName: string;
    artistNameFa?: string;
    album?: string;
    albumFa?: string;
    genre?: string;
    mood?: string;
    accentColor?: string;
    audioUrl?: string;
    pageUrl?: string;
    coverUrl?: string;
    durationSec?: number;
    autoFetchLyrics?: boolean;
    lrcContent?: string;
  }) {
    return apiFetch<{ track: Track; lyricsFetched: boolean; lyricsSource: string }>("/api/admin/import-track", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },
  adminGetTracks(q = "") {
    const sp = q ? `?q=${encodeURIComponent(q)}` : "";
    return apiFetch<{ tracks: Track[]; stats: AdminStats }>(`/api/admin/tracks${sp}`);
  },
  adminUpdateTrack(
    id: string,
    payload: {
      title?: string;
      titleFa?: string;
      artistName?: string;
      artistNameFa?: string;
      album?: string;
      albumFa?: string;
      genre?: string;
      mood?: string;
      accentColor?: string;
    },
  ) {
    return apiFetch<{ track: Track }>(`/api/admin/tracks/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
  },
  adminDeleteTrack(id: string) {
    return apiFetch<{ deleted: boolean; id: string }>(`/api/admin/tracks/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },
  adminGetProxy() {
    return apiFetch<{ proxy: string }>("/api/admin/settings/proxy");
  },
  adminSaveProxy(proxy: string) {
    return apiFetch<{ success: boolean; proxy: string }>("/api/admin/settings/proxy", {
      method: "POST",
      body: JSON.stringify({ proxy }),
    });
  },
  adminTestProxy(proxy?: string) {
    return apiFetch<{ ok: boolean; message: string; latencyMs?: number }>("/api/admin/settings/proxy/test", {
      method: "POST",
      body: JSON.stringify({ proxy }),
    });
  },
  adminYtDlpSearch(q: string, source: "youtube" | "soundcloud" | "spotify" = "youtube", limit = 15) {
    const sp = new URLSearchParams({ q, source, limit: String(limit) });
    return apiFetch<{ query: string; source: string; results: ExternalTrackCandidate[]; error?: string }>(
      `/api/admin/ytdlp-search?${sp.toString()}`,
    );
  },
  adminYtDlpImport(payload: {
    url: string;
    source?: "youtube" | "soundcloud" | "spotify";
    title?: string;
    titleFa?: string;
    artistName?: string;
    artistNameFa?: string;
    album?: string;
    albumFa?: string;
    genre?: string;
    mood?: string;
    accentColor?: string;
    autoFetchLyrics?: boolean;
    lrcContent?: string;
  }) {
    return apiFetch<{ track: Track; lyricsFetched: boolean; lyricsSource: string }>("/api/admin/ytdlp-import", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },
  adminPreviewResolve(url: string) {
    return apiFetch<{ audioUrl: string | null; isPreview?: boolean; coverUrl?: string; title?: string; artistName?: string }>(
      `/api/admin/preview-resolve?url=${encodeURIComponent(url)}`,
    );
  },
  adminStartImport(payload: { candidate: ExternalTrackCandidate; draft?: Record<string, unknown> }) {
    return apiFetch<{ jobId: string; status: string; job: unknown }>("/api/admin/start-import", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },
  adminGetImportJob(jobId: string) {
    return apiFetch<{
      job: {
        id: string;
        candidateId?: string;
        status: "queued" | "downloading" | "processing" | "lyrics" | "completed" | "error";
        progress: number;
        stageFa: string;
        error?: string;
        track?: Track;
      };
    }>(`/api/admin/import-job/${encodeURIComponent(jobId)}`);
  },
  adminBatchImport(items: Array<{ candidate: ExternalTrackCandidate; draft?: Record<string, unknown> }>) {
    return apiFetch<{ jobs: Array<{ jobId: string; candidateId?: string }>; jobIds: string[]; count: number }>("/api/admin/batch-import", {
      method: "POST",
      body: JSON.stringify({ items }),
    });
  },

  // Admin User Management
  adminGetUsers(params?: { q?: string; role?: string; limit?: number; offset?: number }) {
    const sp = new URLSearchParams();
    if (params?.q) sp.set("q", params.q);
    if (params?.role && params.role !== "all") sp.set("role", params.role);
    if (params?.limit) sp.set("limit", String(params.limit));
    if (params?.offset) sp.set("offset", String(params.offset));
    const suffix = sp.toString() ? `?${sp.toString()}` : "";
    return apiFetch<{ users: AdminUser[]; total: number }>(`/api/admin/users${suffix}`);
  },
  adminGetUserDetails(id: string) {
    return apiFetch<AdminUserDetails>(`/api/admin/users/${encodeURIComponent(id)}`);
  },
  adminUpdateUserRole(id: string, role: "user" | "creator" | "admin") {
    return apiFetch<{ user: AdminUser }>(`/api/admin/users/${encodeURIComponent(id)}/role`, {
      method: "PATCH",
      body: JSON.stringify({ role }),
    });
  },
  adminUpdateUserStatus(id: string, isActive: boolean) {
    return apiFetch<{ user: AdminUser }>(`/api/admin/users/${encodeURIComponent(id)}/status`, {
      method: "PATCH",
      body: JSON.stringify({ isActive }),
    });
  },
  adminUpdateUserPermissions(
    id: string,
    permissions: { canAccessGlobalSearch?: boolean; canAccessArchive?: boolean },
  ) {
    return apiFetch<{ user: AdminUser }>(`/api/admin/users/${encodeURIComponent(id)}/permissions`, {
      method: "PATCH",
      body: JSON.stringify(permissions),
    });
  },
  adminGetArchiveAccess() {
    return apiFetch<{
      globalArchiveEnabled: boolean;
      updatedAt: string | null;
      updatedBy: string | null;
      stats: { totalUsers: number; archiveAllowedUsers: number; archiveBlockedUsers: number };
    }>("/api/admin/settings/archive-access");
  },
  adminSetArchiveAccess(globalArchiveEnabled: boolean) {
    return apiFetch<{
      globalArchiveEnabled: boolean;
      updatedAt: string | null;
      updatedBy: string | null;
      stats: { totalUsers: number; archiveAllowedUsers: number; archiveBlockedUsers: number };
    }>("/api/admin/settings/archive-access", {
      method: "PUT",
      body: JSON.stringify({ globalArchiveEnabled }),
    });
  },
  adminDeleteUser(id: string) {
    return apiFetch<{ deleted: boolean; id: string }>(`/api/admin/users/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },

  // Soundify Connect Multi-Device Playback Sync
  async registerDevice(payload: {
    deviceId?: string;
    id?: string;
    name: string;
    type?: "desktop" | "smartphone" | "tablet" | "browser" | "speaker";
    isActive?: boolean;
    brand?: string;
    model?: string;
    osVersion?: string;
    appVersion?: string;
    fcmToken?: string;
  }) {
    const id = payload.id || payload.deviceId || "unknown-device";
    const body = {
      deviceId: id,
      id,
      name: payload.name,
      type: payload.type || "smartphone",
      ...(typeof payload.isActive === "boolean" ? { isActive: payload.isActive } : {}),
      brand: payload.brand || "Android",
      model: payload.model || "Smartphone",
      osVersion: payload.osVersion || "Android",
      appVersion: payload.appVersion || "1.0.0",
      fcmToken: payload.fcmToken,
    };

    try {
      const res = await apiFetch<{
        ok: boolean;
        deviceId: string;
        devices: DeviceInfo[];
        activeDeviceId: string | null;
        state: PlaybackStateSync;
      }>("/api/mobile/v1/connect/devices/register", {
        method: "POST",
        body: JSON.stringify(body),
      }).catch(() =>
        apiFetch<{
          ok: boolean;
          deviceId: string;
          devices: DeviceInfo[];
          activeDeviceId: string | null;
          state: PlaybackStateSync;
        }>("/api/devices/register", {
          method: "POST",
          body: JSON.stringify(body),
        })
      );
      return {
        ...res,
        state: res.state
          ? { ...res.state, track: res.state.track ? normalizeTrack(res.state.track) : null }
          : res.state,
      };
    } catch {
      return {
        ok: false,
        deviceId: id,
        devices: [] as DeviceInfo[],
        activeDeviceId: null,
        state: null as unknown as PlaybackStateSync,
      };
    }
  },
  async getDevices(currentDeviceId?: string) {
    const qs = currentDeviceId ? `?currentDeviceId=${encodeURIComponent(currentDeviceId)}` : "";
    try {
      const res = await apiFetch<{
        devices: DeviceInfo[];
        activeDeviceId: string | null;
        state?: PlaybackStateSync;
      }>(`/api/devices${qs}`).catch(() =>
        apiFetch<{
          devices: DeviceInfo[];
          activeDeviceId: string | null;
          state?: PlaybackStateSync;
        }>(`/api/mobile/v1/devices${qs ? qs.replace("currentDeviceId=", "deviceId=") : ""}`)
      );

      let stateRes = res.state ?? null;
      if (!stateRes) {
        const stateData = await apiFetch<{ state: PlaybackStateSync }>(`/api/devices/state${qs}`)
          .catch(() => apiFetch<{ state: PlaybackStateSync }>("/api/mobile/v1/devices/state"))
          .catch(() => null);
        stateRes = stateData?.state ?? null;
      }

      return {
        devices: res.devices || [],
        activeDeviceId: res.activeDeviceId,
        state: stateRes
          ? { ...stateRes, track: stateRes.track ? normalizeTrack(stateRes.track) : null }
          : (null as unknown as PlaybackStateSync),
      };
    } catch {
      return {
        devices: [] as DeviceInfo[],
        activeDeviceId: null,
        state: null as unknown as PlaybackStateSync,
      };
    }
  },
  async unregisterDevice(deviceId: string) {
    return apiFetch<{ ok: boolean; deletedDeviceId: string }>(
      `/api/devices/${encodeURIComponent(deviceId)}`,
      { method: "DELETE" },
    ).catch(() =>
      apiFetch<{ ok: boolean; deletedDeviceId: string }>(
        `/api/mobile/v1/devices/${encodeURIComponent(deviceId)}`,
        { method: "DELETE" },
      )
    );
  },
  async getPlaybackState(currentDeviceId?: string) {
    const qs = currentDeviceId ? `?currentDeviceId=${encodeURIComponent(currentDeviceId)}` : "";
    try {
      const res = await apiFetch<{
        state: PlaybackStateSync;
        devices?: DeviceInfo[];
        activeDeviceId: string | null;
      }>(`/api/devices/state${qs}`).catch(() =>
        apiFetch<{
          state: PlaybackStateSync;
          devices?: DeviceInfo[];
          activeDeviceId: string | null;
        }>(`/api/mobile/v1/devices/state${qs ? qs.replace("currentDeviceId=", "deviceId=") : ""}`)
      );
      return {
        state: res.state
          ? { ...res.state, track: res.state.track ? normalizeTrack(res.state.track) : null }
          : res.state,
        devices: res.devices || [],
        activeDeviceId: res.activeDeviceId,
      };
    } catch {
      const devRes = await api.getDevices(currentDeviceId);
      return {
        state: devRes.state,
        devices: devRes.devices,
        activeDeviceId: devRes.activeDeviceId,
      };
    }
  },
  async updatePlaybackState(payload: {
    deviceId: string;
    trackId?: string | null;
    track?: Partial<Track> | null;
    isPlaying?: boolean;
    currentTime?: number;
    duration?: number;
    volume?: number;
    repeat?: "off" | "all" | "one";
    shuffle?: boolean;
    takeover?: boolean;
  }) {
    const compactedTrack = compactConnectTrackMetadata(payload.track);
    const body = {
      deviceId: payload.deviceId,
      activeDeviceId: payload.deviceId,
      trackId: payload.trackId,
      ...(compactedTrack ? { track: compactedTrack } : {}),
      isPlaying: payload.isPlaying,
      currentTime: payload.currentTime,
      duration: payload.duration,
      volume: payload.volume,
      repeat: payload.repeat,
      repeatMode: payload.repeat,
      shuffle: payload.shuffle,
      takeover: payload.takeover,
    };
    try {
      const res = await apiFetch<{ ok: boolean; state: PlaybackStateSync }>("/api/devices/state", {
        method: "PUT",
        body: JSON.stringify(body),
      }).catch(() =>
        apiFetch<{ ok: boolean; state: PlaybackStateSync }>("/api/mobile/v1/devices/state", {
          method: "PUT",
          body: JSON.stringify(body),
        })
      );
      return {
        ...res,
        state: res.state
          ? { ...res.state, track: res.state.track ? normalizeTrack(res.state.track) : null }
          : res.state,
      };
    } catch {
      return {
        ok: false,
        state: null as unknown as PlaybackStateSync,
      };
    }
  },
  async sendDeviceCommand(payload: {
    command: string;
    payload?: unknown;
    fromDeviceId?: string;
    targetDeviceId?: string;
  }) {
    const rawCmd = (payload.command || "").trim().toUpperCase();
    let normalizedCmd = rawCmd.toLowerCase();
    const rawParams = (typeof payload.payload === "object" && payload.payload !== null
      ? { ...(payload.payload as Record<string, unknown>) }
      : { value: payload.payload }) as Record<string, unknown>;

    const compactedTrack = compactConnectTrackMetadata(rawParams.track as Partial<Track> | undefined);
    const params: Record<string, unknown> = {
      ...rawParams,
      ...(compactedTrack ? { track: compactedTrack } : {}),
      fromDeviceId: payload.fromDeviceId,
    };

    if (rawCmd === "PLAY_TRACK") {
      normalizedCmd = "play";
      const trk = rawParams.track as { id?: string } | undefined;
      if (trk?.id) params.trackId = trk.id;
      else if (typeof rawParams.trackId === "string") params.trackId = rawParams.trackId;
    } else if (rawCmd === "SET_VOLUME" || rawCmd === "VOLUME") {
      normalizedCmd = "volume";
      if (typeof rawParams.volume === "number") {
        params.volume = rawParams.volume;
      }
    } else if (rawCmd === "SEEK") {
      normalizedCmd = "seek";
      if (typeof rawParams.seconds === "number") {
        params.positionSec = rawParams.seconds;
        params.seconds = rawParams.seconds;
      }
    } else if (rawCmd === "TOGGLE_PLAY") {
      normalizedCmd = "toggle_play";
    } else if (rawCmd === "PREV") {
      normalizedCmd = "prev";
    } else if (rawCmd === "NEXT") {
      normalizedCmd = "next";
    } else if (rawCmd === "SET_REPEAT" || rawCmd === "REPEAT") {
      normalizedCmd = "repeat";
    } else if (rawCmd === "SET_SHUFFLE" || rawCmd === "SHUFFLE") {
      normalizedCmd = "shuffle";
    } else if (rawCmd === "TRANSFER" || rawCmd === "TRANSFER_PLAYBACK") {
      normalizedCmd = "transfer";
    }

    try {
      const res = await apiFetch<{
        ok: boolean;
        command?: string;
        activeDeviceId?: string;
        targetDeviceId?: string;
        params?: unknown;
        state?: PlaybackStateSync;
        devices?: DeviceInfo[];
        transferredTo?: string;
      }>("/api/mobile/v1/connect/command", {
        method: "POST",
        body: JSON.stringify({
          command: normalizedCmd,
          targetDeviceId: payload.targetDeviceId,
          fromDeviceId: payload.fromDeviceId,
          params,
          payload: params,
        }),
      }).catch(() =>
        apiFetch<{
          ok: boolean;
          command?: string;
          activeDeviceId?: string;
          state?: PlaybackStateSync;
          devices?: DeviceInfo[];
          transferredTo?: string;
        }>("/api/devices/command", {
          method: "POST",
          body: JSON.stringify({
            command: rawCmd,
            payload: params,
            fromDeviceId: payload.fromDeviceId,
            targetDeviceId: payload.targetDeviceId,
          }),
        })
      );

      return {
        ok: res.ok,
        command: res.command || payload.command,
        activeDeviceId: ("transferredTo" in res && typeof res.transferredTo === "string" ? res.transferredTo : undefined) ||
          ("activeDeviceId" in res && typeof res.activeDeviceId === "string" ? res.activeDeviceId : undefined) ||
          payload.targetDeviceId ||
          null,
        state: res.state
          ? { ...res.state, track: res.state.track ? normalizeTrack(res.state.track) : null }
          : (null as unknown as PlaybackStateSync),
        devices: ("devices" in res ? (res.devices as DeviceInfo[]) : undefined),
      };
    } catch {
      return {
        ok: false,
        command: payload.command,
        activeDeviceId: payload.targetDeviceId || null,
        state: null as unknown as PlaybackStateSync,
        devices: undefined as DeviceInfo[] | undefined,
      };
    }
  },
  async getBootstrap(): Promise<BootstrapSyncData> {
    const res = await apiFetch<BootstrapSyncData>("/api/mobile/v1/sync/bootstrap");
    return {
      ...res,
      likedTracks: (res.likedTracks || []).map(normalizeTrack),
      recentHistory: (res.recentHistory || []).map(normalizeTrack),
      featuredTracks: (res.featuredTracks || []).map(normalizeTrack),
      playlists: (res.playlists || []).map(normalizePlaylist),
      featuredPlaylists: (res.featuredPlaylists || []).map(normalizePlaylist),
      playbackState: res.playbackState
        ? {
            ...res.playbackState,
            track: res.playbackState.track ? normalizeTrack(res.playbackState.track) : null,
          }
        : res.playbackState,
    };
  },
  getDeltaSync(since: number) {
    return apiFetch<DeltaSyncResponse>(`/api/mobile/v1/sync/delta?since=${since}`);
  },
  async getUserSync(): Promise<UserSyncData> {
    try {
      const boot = await api.getBootstrap();
      if (boot) {
        return {
          user: boot.user,
          likedTrackIds: boot.likedTrackIds || [],
          likedTracks: boot.likedTracks || [],
          repostedTrackIds: [],
          followedArtistIds: [],
          playlists: boot.playlists || [],
          recentHistory: boot.recentHistory || [],
          activeDevices: boot.devices || [],
          devices: boot.devices || [],
          featuredTracks: boot.featuredTracks || [],
          featuredPlaylists: boot.featuredPlaylists || [],
          playbackState: boot.playbackState,
          preferences: {},
          serverTime: boot.serverTime,
          syncVersion: boot.syncVersion,
        };
      }
    } catch {
      // Fallback
    }

    const hasToken = Boolean(getApiToken() || (await getApiTokenAsync()));
    if (hasToken) {
      try {
        const res = await apiFetch<UserSyncData>("/api/user/sync");
        return {
          ...res,
          likedTracks: (res.likedTracks || []).map(normalizeTrack),
          recentHistory: (res.recentHistory || []).map(normalizeTrack),
          playlists: (res.playlists || []).map(normalizePlaylist),
          playbackState: res.playbackState
            ? {
                ...res.playbackState,
                track: res.playbackState.track ? normalizeTrack(res.playbackState.track) : null,
              }
            : res.playbackState,
        };
      } catch {
        // Fallback to offline defaults
      }
    }

    return {
      user: null,
      likedTrackIds: [],
      likedTracks: [],
      repostedTrackIds: [],
      followedArtistIds: [],
      playlists: [],
      recentHistory: [],
      activeDevices: [],
      devices: [],
      featuredTracks: [],
      featuredPlaylists: [],
      playbackState: null as unknown as PlaybackStateSync,
      preferences: {},
      serverTime: Date.now(),
      syncVersion: 1,
    };
  },
  updateUserProfile(payload: UserProfileUpdatePayload) {
    return apiFetch<{ user: User }>("/api/user/profile", {
      method: "PUT",
      body: JSON.stringify(payload),
    });
  },
  changePassword(payload: ChangePasswordPayload) {
    return apiFetch<{ ok: boolean; message: string; messageFa: string }>("/api/user/change-password", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },
  getUserPreferences() {
    return apiFetch<{ preferences: Record<string, unknown> }>("/api/user/preferences");
  },
  updateUserPreferences(preferences: Record<string, unknown>) {
    return apiFetch<{ ok: boolean; preferences: Record<string, unknown> }>("/api/user/preferences", {
      method: "PUT",
      body: JSON.stringify(preferences),
    });
  },
  async registerMobileDevice(payload: MobileDeviceRegistrationPayload): Promise<{ ok: boolean; deviceId: string }> {
    try {
      const res = await api.registerDevice({
        deviceId: payload.id,
        name: payload.name,
        type: payload.type,
        brand: payload.brand,
        model: payload.model,
        osVersion: payload.osVersion,
        appVersion: payload.appVersion,
        fcmToken: payload.fcmToken,
      });
      return { ok: res.ok, deviceId: res.deviceId };
    } catch {
      return apiFetch<{ ok: boolean; deviceId: string }>("/api/mobile/devices/register", {
        method: "POST",
        body: JSON.stringify(payload),
      });
    }
  },
  async mobileHeartbeat(payload: {
    deviceId: string;
    trackId?: string | null;
    track?: Partial<Track> | null;
    isPlaying?: boolean;
    currentTime?: number;
    takeover?: boolean;
  }) {
    const compactedTrack = compactConnectTrackMetadata(payload.track);
    const body = {
      ...payload,
      ...(compactedTrack ? { track: compactedTrack } : {}),
    };
    try {
      const res = await apiFetch<{ ok: boolean; isActivePlayer?: boolean; activeDeviceId?: string | null; timestamp: number }>(
        "/api/mobile/v1/connect/heartbeat",
        {
          method: "POST",
          body: JSON.stringify(body),
        },
      ).catch(() =>
        apiFetch<{ ok: boolean; isActivePlayer?: boolean; activeDeviceId?: string | null; timestamp: number }>(
          "/api/mobile/v1/devices/heartbeat",
          {
            method: "POST",
            body: JSON.stringify(body),
          },
        )
      );
      return { ok: res.ok, isActivePlayer: res.isActivePlayer, activeDeviceId: res.activeDeviceId, timestamp: res.timestamp };
    } catch {
      const res = await apiFetch<{ ok: boolean; timestamp: number }>("/api/mobile/devices/heartbeat", {
        method: "POST",
        body: JSON.stringify(body),
      });
      return { ok: res.ok, timestamp: res.timestamp };
    }
  },
  getMobileStatus() {
    return apiFetch<MobileStatus>("/api/mobile/status");
  },
  getMobileHealth() {
    return apiFetch<MobileHealthDiagnostic>("/api/mobile/health");
  },
  performSecurityHandshake(deviceId?: string) {
    const base = getBackendUrl();
    return performClientHandshake(base, deviceId);
  },
  async sendEncryptedEnvelope<T = unknown>(action: string, data: unknown): Promise<T> {
    if (!getActiveSession()) {
      try {
        await performClientHandshake(getBackendUrl());
      } catch {
        // Allow structural framing fallback when handshake endpoint is unavailable
      }
    }
    const envelope = await encryptPayload({ action, data });
    const resEnvelope = await apiFetch<EncryptedEnvelope>("/api/mobile/sec/envelope", {
      method: "POST",
      body: JSON.stringify(envelope),
    });
    return decryptPayload<T>(resEnvelope);
  },
  verifyTransportSignature(payload: {
    method: string;
    path: string;
    timestamp: number;
    nonce: string;
    body?: string;
    signature: string;
  }) {
    return apiFetch<{ valid: boolean; serverTime: number; reason?: string }>("/api/mobile/sec/verify", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },
  async translateLyrics(payload: {
    lines: string[];
    targetLang: "fa" | "en";
    sourceLang?: string;
    title?: string;
    artist?: string;
  }): Promise<{ translatedLines: string[]; targetLang: "fa" | "en"; provider: string }> {
    const cleanLines = (lines: string[]): string[] =>
      lines.map((line) => {
        let out = (typeof line === "string" ? line : "")
          .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(Number(dec)))
          .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
          .replace(/&quot;/g, '"')
          .replace(/&#039;|&apos;/g, "'")
          .replace(/&amp;/g, "&")
          .replace(/\[\[\s*(?:L|S)?\d+\s*\]\]/gi, "")
          .replace(/§§§+/g, "")
          .trim();
        if (payload.targetLang === "fa" && out) {
          out = out
            .replace(/(?<![آ-ی\u200c])تو را(?![آ-ی\u200c])/g, "تورو")
            .replace(/(?<![آ-ی\u200c])مرا(?![آ-ی\u200c])/g, "منو")
            .replace(/(?<![آ-ی\u200c])او را(?![آ-ی\u200c])/g, "اونو")
            .replace(/(?<![آ-ی\u200c])آن(?:\u200c)?ها را(?![آ-ی\u200c])/g, "اونارو")
            .replace(/(?<![آ-ی\u200c])آن(?:\u200c)?ها(?![آ-ی\u200c])/g, "اونا")
            .replace(/(?<![آ-ی\u200c])بدون کلاه(?![آ-ی\u200c])/g, "واقعاً")
            .replace(/(?<![آ-ی\u200c])بیایید برویم(?![آ-ی\u200c])/g, "بیا بریم")
            .replace(/(?<![آ-ی\u200c])می(?:\u200c|\s)?باشم(?![آ-ی\u200c])/g, "هستم")
            .replace(/(?<![آ-ی\u200c])می(?:\u200c|\s)?باشی(?![آ-ی\u200c])/g, "هستی")
            .replace(/(?<![آ-ی\u200c])می(?:\u200c|\s)?باشد(?![آ-ی\u200c])/g, "هست")
            .replace(/(?<![آ-ی\u200c])خواهد شد(?![آ-ی\u200c])/g, "می‌شه")
            .replace(/(?<![آ-ی\u200c])نخواهد شد(?![آ-ی\u200c])/g, "نمی‌شه")
            .replace(/\s{2,}/g, " ")
            .trim();
        }
        return out;
      });
    const directRes = await translateLyricsDirectly(payload.lines, payload.targetLang, {
      title: payload.title,
      artist: payload.artist,
    });
    if (directRes && directRes.translatedLines.length > 0) {
      return {
        ...directRes,
        translatedLines: cleanLines(directRes.translatedLines),
      };
    }

    try {
      const res = await apiFetch<{ translatedLines: string[]; targetLang: "fa" | "en"; provider: string }>(
        "/api/mobile/v1/lyrics/translate",
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
      );
      return {
        ...res,
        translatedLines: Array.isArray(res?.translatedLines) ? cleanLines(res.translatedLines) : [],
      };
    } catch {
      const res = await apiFetch<{ translatedLines: string[]; targetLang: "fa" | "en"; provider: string }>(
        "/api/lyrics/translate",
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
      );
      return {
        ...res,
        translatedLines: Array.isArray(res?.translatedLines) ? cleanLines(res.translatedLines) : [],
      };
    }
  },
};
