/**
 * Animated Cover Artwork (Motion Canvas) Client & Cache
 *
 * Bridges to native `MotionArtworkPlugin` on Android, maintains an in-memory 64-entry
 * LRU cache (including negative misses), and exposes the persistent user preference
 * (`soundify_motion_artwork`, enabled by default).
 */

import { useEffect, useState } from "react";
import { isAndroidNative } from "./androidBridge";
import type { Track } from "./types";

export const MOTION_ARTWORK_STORAGE_KEY = "soundify_motion_artwork";
export const MOTION_ARTWORK_CHANGED_EVENT = "soundify-motion-artwork-changed";
export type MotionArtworkQuality = "low" | "balanced" | "high";
export const MOTION_ARTWORK_QUALITY_STORAGE_KEY = "soundify_motion_artwork_quality";
export const MOTION_ARTWORK_QUALITY_CHANGED_EVENT = "soundify-motion-artwork-quality-changed";

export interface MotionArtworkResult {
  found: boolean;
  url?: string;
  fallbackUrl?: string;
  portraitUrl?: string;
  source?: "tidal" | "apple" | "community";
  isHls?: boolean;
  withAlbum?: boolean;
}

export interface ArtistReleaseItem {
  id: string;
  title: string;
  coverUrl: string;
  releaseDate?: string;
  recordType?: string;
  explicit?: boolean;
  source: "deezer" | "local";
}

export interface ArtistPlaylistItem {
  id: string;
  title: string;
  coverUrl: string;
  trackCount: number;
  creator?: string;
  source: "spotify-mix" | "deezer";
}

export interface ArtistProfileResult {
  found: boolean;
  heroImageUrl?: string;
  artistName?: string;
  fans?: number;
  source?: string;
  albums: ArtistReleaseItem[];
  playlists: ArtistPlaylistItem[];
  tracks?: Track[];
}

interface MotionArtworkNativePlugin {
  lookup?: (options: {
    title: string;
    artist: string;
    album?: string;
    trackId?: string;
    quality?: MotionArtworkQuality;
    preferPortrait?: boolean;
  }) => Promise<{
    ok?: boolean;
    found?: boolean;
    url?: string;
    fallbackUrl?: string;
    portraitUrl?: string;
    source?: "tidal" | "apple" | "community";
    isHls?: boolean;
  }>;
  lookupArtist?: (options: {
    artist: string;
  }) => Promise<{
    ok?: boolean;
    found?: boolean;
    url?: string;
    source?: "tidal" | "apple" | "community";
  }>;
  lookupArtistProfile?: (options: {
    artist: string;
    seedTitle?: string;
    seedAlbum?: string;
    seedTrackId?: string;
  }) => Promise<{
    ok?: boolean;
    found?: boolean;
    artistName?: string;
    heroImageUrl?: string;
    fans?: number;
    source?: string;
    albums?: Array<{
      id?: string;
      title?: string;
      coverUrl?: string;
      releaseDate?: string;
      recordType?: string;
      explicit?: boolean;
      source?: string;
    }>;
    playlists?: Array<{
      id?: string;
      title?: string;
      coverUrl?: string;
      trackCount?: number;
      creator?: string;
      source?: string;
    }>;
    tracks?: Array<{
      id?: string;
      title?: string;
      artistName?: string;
      album?: string;
      coverUrl?: string;
      durationSec?: number;
      releaseDate?: string;
      explicit?: boolean;
      source?: string;
    }>;
  }>;
  fetchArtistCollectionTracks?: (options: {
    type: "album" | "playlist";
    id: string;
    artistName?: string;
    albumTitle?: string;
    coverUrl?: string;
    releaseDate?: string;
  }) => Promise<{
    ok?: boolean;
    tracks?: Array<{
      id?: string;
      title?: string;
      artistName?: string;
      album?: string;
      coverUrl?: string;
      durationSec?: number;
      explicit?: boolean;
      releaseDate?: string;
    }>;
  }>;
  resolveTrackCovers?: (options: {
    tracks: Array<{ id: string; title: string; artist: string }>;
  }) => Promise<{
    ok?: boolean;
    covers?: Record<string, string>;
  }>;
  clearNegativeCache?: () => Promise<{ ok?: boolean }>;
  resolveExternalLink?: (options: { url: string }) => Promise<{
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
      id?: string;
      title?: string;
      artistName?: string;
      album?: string;
      coverUrl?: string;
      durationSec?: number;
      releaseDate?: string;
      explicit?: boolean;
      pageUrl?: string;
      source?: string;
    }>;
  }>;
}

const LRU_LIMIT = 64;
const ARTIST_LRU_LIMIT = 32;
const TRACK_COVER_LRU_LIMIT = 256;
const motionLruCache = new Map<string, MotionArtworkResult>();
const motionInFlight = new Map<string, Promise<MotionArtworkResult>>();
const artistMotionLruCache = new Map<string, MotionArtworkResult>();
const artistProfileLruCache = new Map<string, ArtistProfileResult>();
const trackCoverLruCache = new Map<string, string>();

export function clearMotionArtworkCache(): void {
  motionLruCache.clear();
  artistMotionLruCache.clear();
  artistProfileLruCache.clear();
  trackCoverLruCache.clear();
}

function setBoundedLruEntry<T>(
  cache: Map<string, T>,
  limit: number,
  key: string,
  val: T,
): void {
  if (cache.has(key)) {
    cache.delete(key);
  } else if (cache.size >= limit) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, val);
}

function getMotionArtworkNativePlugin(): MotionArtworkNativePlugin | null {
  if (!isAndroidNative()) return null;
  const win =
    typeof window !== "undefined"
      ? window
      : (globalThis as unknown as { window?: Window & typeof globalThis }).window;
  const plugins = win?.Capacitor?.Plugins as Record<string, unknown> | undefined;
  return (plugins?.MotionArtwork as MotionArtworkNativePlugin) || null;
}

export function getMotionArtworkEnabled(): boolean {
  if (typeof window === "undefined") return true;
  try {
    const raw = window.localStorage.getItem(MOTION_ARTWORK_STORAGE_KEY);
    if (raw === "false") return false;
    return true;
  } catch {
    return true;
  }
}

export function setMotionArtworkEnabled(enabled: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(MOTION_ARTWORK_STORAGE_KEY, String(enabled));
    window.dispatchEvent(new CustomEvent(MOTION_ARTWORK_CHANGED_EVENT, { detail: enabled }));
  } catch {}
}

export function useMotionArtworkEnabled(): boolean {
  const [enabled, setEnabled] = useState<boolean>(() => getMotionArtworkEnabled());

  useEffect(() => {
    const sync = () => setEnabled(getMotionArtworkEnabled());
    window.addEventListener(MOTION_ARTWORK_CHANGED_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(MOTION_ARTWORK_CHANGED_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  return enabled;
}

export function normalizeMotionArtworkQuality(raw: unknown): MotionArtworkQuality {
  if (raw === "balanced" || raw === "high" || raw === "low") return raw;
  return "low";
}

export function getMotionArtworkQuality(): MotionArtworkQuality {
  if (typeof window === "undefined") return "low";
  try {
    return normalizeMotionArtworkQuality(
      window.localStorage.getItem(MOTION_ARTWORK_QUALITY_STORAGE_KEY),
    );
  } catch {
    return "low";
  }
}

export function setMotionArtworkQuality(quality: MotionArtworkQuality): void {
  const normalized = normalizeMotionArtworkQuality(quality);
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(MOTION_ARTWORK_QUALITY_STORAGE_KEY, normalized);
    motionLruCache.clear();
    motionInFlight.clear();
    void getMotionArtworkNativePlugin()?.clearNegativeCache?.().catch(() => {});
    const ytPlugin = (window.Capacitor?.Plugins as Record<string, unknown> | undefined)?.YouTubeDirect as
      | { clearCanvasNegativeCache?: () => Promise<unknown> }
      | undefined;
    void ytPlugin?.clearCanvasNegativeCache?.().catch(() => {});
    window.dispatchEvent(
      new CustomEvent(MOTION_ARTWORK_QUALITY_CHANGED_EVENT, { detail: normalized }),
    );
  } catch {}
}

export function useMotionArtworkQuality(): MotionArtworkQuality {
  const [quality, setQuality] = useState<MotionArtworkQuality>(() => getMotionArtworkQuality());

  useEffect(() => {
    const sync = () => setQuality(getMotionArtworkQuality());
    window.addEventListener(MOTION_ARTWORK_QUALITY_CHANGED_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(MOTION_ARTWORK_QUALITY_CHANGED_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  return quality;
}

export async function lookupMotionArtwork(
  track: Track | null | undefined,
  qualityOverride?: MotionArtworkQuality,
  preferPortrait = false,
): Promise<MotionArtworkResult> {
  if (!track || !track.title || !track.artistName) {
    return { found: false };
  }

  const quality = qualityOverride
    ? normalizeMotionArtworkQuality(qualityOverride)
    : getMotionArtworkQuality();
  const hasAlbum = Boolean(track.album?.trim());
  const baseKey =
    track.id || `${track.title.trim().toLowerCase()}|${track.artistName.trim().toLowerCase()}`;
  const key = `${baseKey}|q:${quality}|p:${preferPortrait ? 1 : 0}`;
  const cached = motionLruCache.get(key);
  if (cached && (cached.found || cached.withAlbum || !hasAlbum)) {
    setBoundedLruEntry(motionLruCache, LRU_LIMIT, key, cached);
    return cached;
  }

  const inFlightKey = `${key}|${hasAlbum ? track.album!.trim().toLowerCase() : ""}`;
  const existing = motionInFlight.get(inFlightKey);
  if (existing) {
    return existing;
  }

  const plugin = getMotionArtworkNativePlugin();
  if (!plugin?.lookup) {
    return { found: false };
  }

  const req = (async (): Promise<MotionArtworkResult> => {
    try {
      const res = await plugin.lookup!({
        title: track.title,
        artist: track.artistName,
        album: track.album || "",
        trackId: track.id,
        quality,
        preferPortrait,
      });
      if (!res?.ok) {
        return { found: false };
      }
      const normalized: MotionArtworkResult =
        res.found && res.url
          ? {
              found: true,
              url: res.url,
              fallbackUrl: res.fallbackUrl || undefined,
              portraitUrl: res.portraitUrl || undefined,
              source: res.source === "apple" ? "apple" : res.source === "community" ? "community" : "tidal",
              isHls: Boolean(res.isHls),
              withAlbum: hasAlbum,
            }
          : { found: false, withAlbum: hasAlbum };
      setBoundedLruEntry(motionLruCache, LRU_LIMIT, key, normalized);
      return normalized;
    } catch {
      return { found: false };
    }
  })();
  motionInFlight.set(inFlightKey, req);
  void req.finally(() => {
    if (motionInFlight.get(inFlightKey) === req) {
      motionInFlight.delete(inFlightKey);
    }
  });
  return req;
}

export async function lookupArtistMotionArtwork(
  artistName: string | null | undefined,
): Promise<MotionArtworkResult> {
  const cleanArtist = (artistName || "").trim();
  if (!cleanArtist) {
    return { found: false };
  }

  const key = cleanArtist.toLowerCase();
  const cached = artistMotionLruCache.get(key);
  if (cached) {
    setBoundedLruEntry(artistMotionLruCache, ARTIST_LRU_LIMIT, key, cached);
    return cached;
  }

  const plugin = getMotionArtworkNativePlugin();
  if (!plugin?.lookupArtist) {
    return { found: false };
  }

  try {
    const res = await plugin.lookupArtist({ artist: cleanArtist });
    if (!res?.ok) {
      return { found: false };
    }
    const normalized: MotionArtworkResult =
      res.found && res.url
        ? {
            found: true,
            url: res.url,
            source: res.source === "tidal" ? "tidal" : "apple",
          }
        : { found: false };
    setBoundedLruEntry(artistMotionLruCache, ARTIST_LRU_LIMIT, key, normalized);
    return normalized;
  } catch {
    return { found: false };
  }
}

export interface ArtistLookupSeed {
  title?: string;
  album?: string;
  trackId?: string;
}

const artistLookupSeeds = new Map<string, ArtistLookupSeed>();

export function setArtistLookupSeed(
  artistName: string | null | undefined,
  seed: ArtistLookupSeed | null | undefined,
): void {
  const cleanArtist = (artistName || "").trim().toLowerCase();
  if (!cleanArtist) return;
  if (!seed || (!seed.title && !seed.album && !seed.trackId)) {
    artistLookupSeeds.delete(cleanArtist);
    return;
  }
  artistLookupSeeds.set(cleanArtist, {
    title: seed.title?.trim() || undefined,
    album: seed.album?.trim() || undefined,
    trackId: seed.trackId?.trim() || undefined,
  });
}

export function getCachedArtistProfileSync(
  artistName: string | null | undefined,
  seedTitle?: string | null,
): ArtistProfileResult | null {
  const cleanArtist = (artistName || "").trim();
  if (!cleanArtist) return null;
  const lower = cleanArtist.toLowerCase();
  const explicitSeed = seedTitle?.trim().toLowerCase() || "";
  if (explicitSeed) {
    const exact = artistProfileLruCache.get(`${lower}::${explicitSeed}`);
    if (exact) return exact;
  }
  const storedSeed = artistLookupSeeds.get(lower);
  if (storedSeed?.title) {
    const seedHit = artistProfileLruCache.get(`${lower}::${storedSeed.title.trim().toLowerCase()}`);
    if (seedHit) return seedHit;
  }
  const baseHit = artistProfileLruCache.get(lower);
  if (baseHit) return baseHit;
  for (const [k, val] of artistProfileLruCache.entries()) {
    if (k.startsWith(`${lower}::`)) return val;
  }
  return null;
}

export async function lookupArtistProfile(
  artistName: string | null | undefined,
): Promise<ArtistProfileResult> {
  const cleanArtist = (artistName || "").trim();
  const empty: ArtistProfileResult = { found: false, albums: [], playlists: [] };
  if (!cleanArtist) {
    return empty;
  }

  const seed = artistLookupSeeds.get(cleanArtist.toLowerCase());
  const seedKey = seed?.title ? `::${seed.title.trim().toLowerCase()}` : "";
  const key = `${cleanArtist.toLowerCase()}${seedKey}`;
  const cached = artistProfileLruCache.get(key);
  if (cached) {
    setBoundedLruEntry(artistProfileLruCache, ARTIST_LRU_LIMIT, key, cached);
    return cached;
  }

  const plugin = getMotionArtworkNativePlugin();
  if (!plugin?.lookupArtistProfile) {
    return empty;
  }

  try {
    const res = await plugin.lookupArtistProfile({
      artist: cleanArtist,
      ...(seed?.title ? { seedTitle: seed.title } : {}),
      ...(seed?.album ? { seedAlbum: seed.album } : {}),
      ...(seed?.trackId ? { seedTrackId: seed.trackId } : {}),
    });
    if (!res?.ok) {
      return empty;
    }

    const albums: ArtistReleaseItem[] = Array.isArray(res.albums)
      ? res.albums
          .filter((a): a is NonNullable<typeof a> & { id: string; title: string } => Boolean(a?.id && a?.title))
          .map((a) => ({
            id: String(a.id),
            title: String(a.title).trim(),
            coverUrl: String(a.coverUrl || "").trim(),
            releaseDate: a.releaseDate ? String(a.releaseDate).trim() : undefined,
            recordType: a.recordType ? String(a.recordType).trim() : undefined,
            explicit: Boolean(a.explicit),
            source: "deezer" as const,
          }))
      : [];

    const playlists: ArtistPlaylistItem[] = Array.isArray(res.playlists)
      ? res.playlists
          .filter((p): p is NonNullable<typeof p> & { id: string; title: string } => Boolean(p?.id && p?.title))
          .map((p) => ({
            id: String(p.id),
            title: String(p.title).trim(),
            coverUrl: String(p.coverUrl || "").trim(),
            trackCount: typeof p.trackCount === "number" ? p.trackCount : 0,
            creator: p.creator ? String(p.creator).trim() : undefined,
            source: "deezer" as const,
          }))
      : [];

    const officialTracks: Track[] = Array.isArray(res.tracks)
      ? res.tracks
          .filter((tr): tr is NonNullable<typeof tr> & { title: string } => Boolean(tr?.title && tr?.title.trim()))
          .map((tr, idx) => {
            const trackId = String(tr.id || `ext-spotify-official-${idx}`).trim();
            const title = String(tr.title).trim();
            const artist = String(tr.artistName || res.artistName || cleanArtist).trim();
            const album = String(tr.album || "Spotify").trim();
            const cover = String(tr.coverUrl || "").trim();
            const durationSec = typeof tr.durationSec === "number" && tr.durationSec > 0 ? Math.round(tr.durationSec) : 180;
            return {
              id: trackId,
              title,
              titleFa: title,
              artistId: `ext-artist-${artist.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 32) || "spotify"}`,
              artistName: artist,
              artistNameFa: artist,
              artistAvatarColor: "#1DB954",
              album,
              albumFa: album,
              genre: "Spotify",
              mood: "Energetic",
              durationSec,
              audioUrl: `/api/stream/external?url=${encodeURIComponent(trackId)}&id=${encodeURIComponent(trackId)}&title=${encodeURIComponent(title)}&artist=${encodeURIComponent(artist)}`,
              coverUrl: cover || "",
              accentColor: "#1DB954",
              waveform: [0.35, 0.58, 0.72, 0.45, 0.8, 0.63, 0.48, 0.7, 0.54, 0.62],
              hasLyrics: false,
              lyricsSource: "none",
              playsCount: 0,
              likesCount: 0,
              repostsCount: 0,
              likedByMe: false,
              repostedByMe: false,
              uploadedBy: "spotify",
              createdAt: tr.releaseDate || new Date().toISOString(),
              releaseDate: tr.releaseDate ? String(tr.releaseDate).trim() : undefined,
              source: "spotify",
              qualityLabel: "Spotify High",
              isExplicit: Boolean(tr.explicit),
              explicit: Boolean(tr.explicit),
            };
          })
      : [];

    const heroImageUrl = res.heroImageUrl ? String(res.heroImageUrl).trim() : "";
    const normalized: ArtistProfileResult = {
      found: Boolean(heroImageUrl || albums.length > 0 || playlists.length > 0 || officialTracks.length > 0),
      heroImageUrl: heroImageUrl || undefined,
      artistName: res.artistName ? String(res.artistName).trim() : cleanArtist,
      fans: typeof res.fans === "number" && res.fans > 0 ? res.fans : undefined,
      source: res.source ? String(res.source).trim() : undefined,
      albums,
      playlists,
      tracks: officialTracks,
    };

    setBoundedLruEntry(artistProfileLruCache, ARTIST_LRU_LIMIT, key, normalized);
    return normalized;
  } catch {
    return empty;
  }
}

export async function fetchArtistCollectionTracks(opts: {
  type: "album" | "playlist";
  id: string;
  artistName?: string;
  albumTitle?: string;
  coverUrl?: string;
  releaseDate?: string;
}): Promise<Track[]> {
  const plugin = getMotionArtworkNativePlugin();
  if (!plugin?.fetchArtistCollectionTracks || !opts.id) {
    return [];
  }

  try {
    const res = await plugin.fetchArtistCollectionTracks(opts);
    if (!res?.ok || !Array.isArray(res.tracks)) {
      return [];
    }

    return res.tracks
      .filter((t) => Boolean(t?.id && t?.title))
      .map((item) => {
        const cleanId = `ext-spotify-dz-${String(item.id)}`;
        const title = String(item.title || "").trim();
        const artist = String(item.artistName || opts.artistName || "").trim() || "Artist";
        const album = String(item.album || opts.albumTitle || "Spotify").trim();
        const cover = String(item.coverUrl || opts.coverUrl || "").trim();
        const explicitFlag = Boolean(item.explicit);
        const relDate = item.releaseDate || opts.releaseDate;

        return {
          id: cleanId,
          title,
          titleFa: title,
          artistId: "ext-artist-spotify",
          artistName: artist,
          artistNameFa: artist,
          artistAvatarColor: "#1DB954",
          album,
          albumFa: album,
          genre: "Global",
          mood: "",
          durationSec: typeof item.durationSec === "number" && item.durationSec > 0 ? Math.round(item.durationSec) : 0,
          audioUrl: "",
          coverUrl: cover,
          accentColor: "#1DB954",
          waveform: [],
          hasLyrics: false,
          lyricsSource: "none",
          playsCount: 0,
          likesCount: 0,
          repostsCount: 0,
          likedByMe: false,
          repostedByMe: false,
          releaseDate: relDate,
          createdAt: relDate,
          source: "spotify",
          qualityLabel: "Spotify High",
          explicit: explicitFlag,
          isExplicit: explicitFlag,
        };
      });
  } catch {
    return [];
  }
}

export async function resolveTrackCoversBatch(
  tracks: Array<{ id: string; title: string; artistName: string }>,
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  if (!Array.isArray(tracks) || tracks.length === 0) return out;

  const missing: Array<{ id: string; title: string; artist: string; cacheKey: string }> = [];
  for (const t of tracks) {
    if (!t?.id || !t?.title) continue;
    const cacheKey = `${(t.artistName || "").trim().toLowerCase()}|${t.title.trim().toLowerCase()}`;
    const cached = trackCoverLruCache.get(cacheKey);
    if (cached) {
      out[t.id] = cached;
    } else {
      missing.push({
        id: t.id,
        title: t.title.trim(),
        artist: (t.artistName || "").trim(),
        cacheKey,
      });
    }
  }

  if (missing.length === 0) return out;

  const plugin = getMotionArtworkNativePlugin();
  if (!plugin?.resolveTrackCovers) return out;

  try {
    const res = await plugin.resolveTrackCovers({
      tracks: missing.slice(0, 24).map(({ id, title, artist }) => ({ id, title, artist })),
    });
    if (res?.ok && res.covers) {
      for (const item of missing) {
        const coverUrl = res.covers[item.id];
        if (typeof coverUrl === "string" && coverUrl.startsWith("http")) {
          out[item.id] = coverUrl;
          setBoundedLruEntry(trackCoverLruCache, TRACK_COVER_LRU_LIMIT, item.cacheKey, coverUrl);
        }
      }
    }
  } catch {}

  return out;
}

export interface NativeExternalLinkResolution {
  ok: boolean;
  kind: "track" | "playlist";
  playlist: {
    id: string;
    title: string;
    creator: string;
    coverUrl: string;
    source: "apple" | "spotify";
    sourceUrl: string;
  };
  tracks: Array<{
    id: string;
    title: string;
    artistName: string;
    album: string;
    coverUrl: string;
    durationSec: number;
    releaseDate?: string;
    explicit?: boolean;
    pageUrl: string;
    source: "apple" | "spotify";
  }>;
}

/**
 * Resolves an Apple Music or Spotify link natively via `MotionArtworkPlugin` (zero WebView CORS),
 * with a browser CORS fallback for Apple Music song/album iTunes Lookup (`itunes.apple.com/lookup`).
 */
export async function resolveExternalLinkNative(rawUrl: string): Promise<NativeExternalLinkResolution | null> {
  const cleanUrl = (rawUrl || "").trim();
  if (!cleanUrl) return null;

  const plugin = getMotionArtworkNativePlugin();
  if (plugin?.resolveExternalLink) {
    try {
      const res = await Promise.race([
        plugin.resolveExternalLink({ url: cleanUrl }),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 9000)),
      ]);
      if (res?.ok && Array.isArray(res.tracks) && res.tracks.length > 0 && res.playlist?.title) {
        const src: "apple" | "spotify" = res.playlist.source === "apple" ? "apple" : "spotify";
        const mappedTracks = res.tracks
          .filter((t) => Boolean(t?.title))
          .map((t, idx) => ({
            id: String(t.id || `ext-${src}-${idx}`).trim(),
            title: String(t.title || "").trim(),
            artistName: String(t.artistName || res.playlist?.creator || (src === "apple" ? "Apple Music" : "Spotify")).trim(),
            album: String(t.album || res.playlist?.title || (src === "apple" ? "Apple Music" : "Spotify")).trim(),
            coverUrl: String(t.coverUrl || res.playlist?.coverUrl || "").trim(),
            durationSec: typeof t.durationSec === "number" && t.durationSec > 0 ? Math.round(t.durationSec) : 180,
            releaseDate: t.releaseDate ? String(t.releaseDate).trim() : undefined,
            explicit: Boolean(t.explicit),
            pageUrl: String(t.pageUrl || cleanUrl).trim(),
            source: (t.source === "apple" ? "apple" : "spotify") as "apple" | "spotify",
          }));
        if (mappedTracks.length > 0) {
          return {
            ok: true,
            kind: res.kind === "playlist" ? "playlist" : "track",
            playlist: {
              id: String(res.playlist.id || `ext-pl-${src}`).trim(),
              title: String(res.playlist.title).trim(),
              creator: String(res.playlist.creator || (src === "apple" ? "Apple Music" : "Spotify")).trim(),
              coverUrl: String(res.playlist.coverUrl || mappedTracks[0].coverUrl || "").trim(),
              source: src,
              sourceUrl: String(res.playlist.sourceUrl || cleanUrl).trim(),
            },
            tracks: mappedTracks,
          };
        }
      }
    } catch {}
  }

  // Web / non-Android CORS fallback for Apple Music song or album URLs
  try {
    const parsed = new URL(cleanUrl);
    if (parsed.hostname.replace(/^www\./i, "").toLowerCase() === "music.apple.com") {
      const iParam = (parsed.searchParams.get("i") || "").trim();
      const songM = parsed.pathname.match(/\/song\/(?:[^/]+\/)?(\d+)/i);
      const albumM = parsed.pathname.match(/\/album\/(?:[^/]+\/)?(\d+)/i);
      const trackId = /^\d+$/.test(iParam) ? iParam : songM?.[1] || "";

      if (trackId) {
        const res = await fetch(`https://itunes.apple.com/lookup?id=${trackId}`);
        if (res.ok) {
          const data = (await res.json()) as {
            results?: Array<{
              trackName?: string;
              artistName?: string;
              collectionName?: string;
              artworkUrl100?: string;
              trackTimeMillis?: number;
              releaseDate?: string;
              trackExplicitness?: string;
            }>;
          };
          const item = data.results?.find((r) => Boolean(r.trackName));
          if (item?.trackName) {
            const cover = (item.artworkUrl100 || "").replace(/\d+x\d+bb/, "600x600bb");
            const artist = item.artistName || "Apple Music";
            return {
              ok: true,
              kind: "track",
              playlist: {
                id: `ext-pl-apple-${trackId}`,
                title: item.trackName,
                creator: artist,
                coverUrl: cover,
                source: "apple",
                sourceUrl: cleanUrl,
              },
              tracks: [
                {
                  id: `ext-apple-${trackId}`,
                  title: item.trackName,
                  artistName: artist,
                  album: item.collectionName || "Apple Music",
                  coverUrl: cover,
                  durationSec: Math.max(1, Math.round((item.trackTimeMillis || 180_000) / 1000)),
                  releaseDate: item.releaseDate ? item.releaseDate.slice(0, 10) : undefined,
                  explicit: item.trackExplicitness === "explicit",
                  pageUrl: cleanUrl,
                  source: "apple",
                },
              ],
            };
          }
        }
      } else if (albumM?.[1]) {
        const albumId = albumM[1];
        const res = await fetch(`https://itunes.apple.com/lookup?id=${albumId}&entity=song&limit=100`);
        if (res.ok) {
          const data = (await res.json()) as {
            results?: Array<{
              wrapperType?: string;
              trackId?: number;
              trackName?: string;
              artistName?: string;
              collectionName?: string;
              artworkUrl100?: string;
              trackTimeMillis?: number;
              releaseDate?: string;
              trackExplicitness?: string;
              trackViewUrl?: string;
            }>;
          };
          const col = data.results?.find((r) => r.wrapperType === "collection");
          const songs = (data.results || []).filter((r) => r.wrapperType === "track" && r.trackId && r.trackName);
          if (songs.length > 0) {
            const colCover = (col?.artworkUrl100 || "").replace(/\d+x\d+bb/, "600x600bb");
            const colTitle = col?.collectionName || songs[0]?.collectionName || "Apple Music Album";
            const colArtist = col?.artistName || songs[0]?.artistName || "Apple Music";
            return {
              ok: true,
              kind: "playlist",
              playlist: {
                id: `ext-pl-apple-al-${albumId}`,
                title: colTitle,
                creator: colArtist,
                coverUrl: colCover,
                source: "apple",
                sourceUrl: cleanUrl,
              },
              tracks: songs.map((s) => ({
                id: `ext-apple-${s.trackId}`,
                title: s.trackName!,
                artistName: s.artistName || colArtist,
                album: colTitle,
                coverUrl: (s.artworkUrl100 || "").replace(/\d+x\d+bb/, "600x600bb") || colCover,
                durationSec: Math.max(1, Math.round((s.trackTimeMillis || 180_000) / 1000)),
                releaseDate: s.releaseDate ? s.releaseDate.slice(0, 10) : undefined,
                explicit: s.trackExplicitness === "explicit",
                pageUrl: s.trackViewUrl || cleanUrl,
                source: "apple",
              })),
            };
          }
        }
      }
    }
  } catch {}

  return null;
}
