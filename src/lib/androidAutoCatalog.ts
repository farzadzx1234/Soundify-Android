/**
 * Android Auto Catalog Bridge
 *
 * Keeps the native SoundifyAutoBrowseService (Media3 MediaLibraryService) synchronized
 * with Soundify's real user Home, Recently Played, Liked Songs, Top Replay,
 * and Custom Playlists so the car head unit mirrors the phone app in Persian or English.
 */

import { isAndroidNative } from "./androidBridge";
import { getApiToken, resolveMediaUrl } from "./api";
import { getCustomPlaylists } from "./customPlaylists";
import { FALLBACK_PLAYLISTS, FALLBACK_TRACKS } from "./fallbackSeedData";
import { getListeningProfile, getReplaySummary } from "./listeningPersonalization";
import type { Track } from "./types";

export interface AutoCatalogTrackEntry {
  id: string;
  title: string;
  titleFa?: string;
  artist: string;
  artistFa?: string;
  album?: string;
  coverUrl?: string;
  durationSec?: number;
  pageUrl?: string;
}

export interface AutoCatalogPlaylistEntry {
  id: string;
  title: string;
  titleFa?: string;
  coverUrl?: string;
  tracks: AutoCatalogTrackEntry[];
}

export interface AutoCatalogSnapshotPayload {
  lang: "fa" | "en";
  authToken?: string;
  updatedAt: number;
  recentTracks: AutoCatalogTrackEntry[];
  homeTracks: AutoCatalogTrackEntry[];
  likedTracks: AutoCatalogTrackEntry[];
  replayTracks: AutoCatalogTrackEntry[];
  playlists: AutoCatalogPlaylistEntry[];
}

const MAX_SECTION_TRACKS = 24;
const MAX_PLAYLISTS = 14;
const MAX_PLAYLIST_TRACKS = 35;

const registeredHomeTracks: Track[] = [];
const registeredLikedTracks: Track[] = [];
const registeredTrackLookup = new Map<string, Track>();

let debounceTimer: number | null = null;
let lastDispatchedHash = "";

function extractYouTubeVideoIdForCover(track?: { id?: string; pageUrl?: string }): string | null {
  const candidates = [track?.pageUrl, track?.id];
  for (const raw of candidates) {
    if (!raw || typeof raw !== "string") continue;
    const s = raw.trim();
    const watchMatch = s.match(/(?:youtube\.com\/watch\?.*?\bv=|youtu\.be\/|youtube\.com\/shorts\/|youtube\.com\/embed\/)([A-Za-z0-9_-]{11})/);
    if (watchMatch?.[1]) return watchMatch[1];
    const prefixMatch = s.match(/^(?:yt|youtube)[_:-]([A-Za-z0-9_-]{11})$/i);
    if (prefixMatch?.[1]) return prefixMatch[1];
  }
  return null;
}

function normalizeAutoCoverUrl(
  rawCover?: string,
  track?: { id?: string; pageUrl?: string },
): string {
  const ytFallbackId = extractYouTubeVideoIdForCover(track);
  const ytFallbackUrl = ytFallbackId ? `https://i.ytimg.com/vi/${ytFallbackId}/hqdefault.jpg` : "";
  if (!rawCover) return ytFallbackUrl;
  const trimmed = rawCover.trim();
  if (!trimmed || trimmed.startsWith("blob:") || trimmed.startsWith("data:")) {
    return ytFallbackUrl;
  }
  try {
    const resolved = resolveMediaUrl(trimmed);
    if (resolved && (resolved.startsWith("https://") || resolved.startsWith("http://"))) {
      return resolved;
    }
  } catch {}
  return ytFallbackUrl;
}

function toAutoTrackEntry(track: {
  id?: string;
  title?: string;
  titleFa?: string;
  artistName?: string;
  artistNameFa?: string;
  album?: string;
  coverUrl?: string;
  durationSec?: number;
  pageUrl?: string;
}): AutoCatalogTrackEntry | null {
  if (!track?.id) return null;
  return {
    id: track.id,
    title: track.title || "Soundify",
    titleFa: track.titleFa || undefined,
    artist: track.artistName || "Soundify",
    artistFa: track.artistNameFa || undefined,
    album: track.album || undefined,
    coverUrl: normalizeAutoCoverUrl(track.coverUrl, { id: track.id, pageUrl: track.pageUrl }) || undefined,
    durationSec: typeof track.durationSec === "number" && track.durationSec > 0 ? Math.round(track.durationSec) : undefined,
    pageUrl: track.pageUrl || undefined,
  };
}

function dedupeEntries(items: Array<AutoCatalogTrackEntry | null>, limit: number): AutoCatalogTrackEntry[] {
  const seen = new Set<string>();
  const out: AutoCatalogTrackEntry[] = [];
  for (const item of items) {
    if (!item || !item.id || seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
    if (out.length >= limit) break;
  }
  return out;
}

function detectCurrentAppLang(): "fa" | "en" {
  if (typeof window === "undefined") return "en";
  try {
    const stored = window.localStorage.getItem("soundify_lang");
    if (stored === "en" || stored === "fa") return stored;
    const htmlLang = document.documentElement?.lang;
    if (htmlLang === "fa" || htmlLang === "en") return htmlLang;
  } catch {}
  return "fa";
}

function getNativeMediaSessionPlugin(): {
  syncAutoCatalog?: (opts: { catalogJson: string }) => Promise<void>;
  updateLikeState?: (opts: { trackId: string; liked: boolean }) => Promise<void>;
} | null {
  if (typeof window === "undefined") return null;
  const cap = (window as unknown as { Capacitor?: { Plugins?: Record<string, unknown> } }).Capacitor;
  const plugin = cap?.Plugins?.MediaSessionPlugin as
    | {
        syncAutoCatalog?: (opts: { catalogJson: string }) => Promise<void>;
        updateLikeState?: (opts: { trackId: string; liked: boolean }) => Promise<void>;
      }
    | undefined;
  return plugin || null;
}

export function registerAutoCatalogTracks(bucket: "home" | "liked", tracks: Track[]): void {
  if (!Array.isArray(tracks) || tracks.length === 0) return;
  const target = bucket === "liked" ? registeredLikedTracks : registeredHomeTracks;
  target.length = 0;
  for (const tr of tracks.slice(0, MAX_SECTION_TRACKS)) {
    if (!tr?.id) continue;
    target.push(tr);
    registeredTrackLookup.set(tr.id, tr);
    while (registeredTrackLookup.size > 300) {
      const oldestKey = registeredTrackLookup.keys().next().value;
      if (oldestKey === undefined) break;
      registeredTrackLookup.delete(oldestKey);
    }
  }
  scheduleAndroidAutoCatalogSync();
}

function resolveFallbackPlaylistTracks(playlistCoverUrls?: string[]): Track[] {
  if (!Array.isArray(playlistCoverUrls) || playlistCoverUrls.length === 0) return [];
  const matched: Track[] = [];
  const seen = new Set<string>();
  for (const cu of playlistCoverUrls) {
    const found = FALLBACK_TRACKS.find((tr) => tr.coverUrl === cu);
    if (found && !seen.has(found.id)) {
      seen.add(found.id);
      matched.push(found);
    }
  }
  return matched;
}

export function findTrackInAutoCatalogCache(trackId: string): Track | null {
  if (!trackId) return null;
  const hit = registeredTrackLookup.get(trackId);
  if (hit) return hit;

  const playlists = getCustomPlaylists();
  for (const pl of playlists) {
    const found = pl.tracks.find((t) => t.id === trackId);
    if (found) return found;
  }

  const fbTrack = FALLBACK_TRACKS.find((t) => t.id === trackId);
  if (fbTrack) return fbTrack;

  const profile = getListeningProfile();
  const snap = profile.tracks[trackId]?.trackSnapshot;
  if (snap) return snap;

  return null;
}

export function findPlaylistInAutoCatalogCache(playlistId: string): { id: string; tracks: Track[] } | null {
  if (!playlistId) return null;
  const custom = getCustomPlaylists().find((p) => p.id === playlistId);
  if (custom) return { id: custom.id, tracks: custom.tracks };
  const fb = FALLBACK_PLAYLISTS.find((p) => p.id === playlistId);
  if (fb) {
    const tracks = resolveFallbackPlaylistTracks(fb.coverUrls);
    if (tracks.length > 0) return { id: fb.id, tracks };
  }
  return null;
}

export function buildAndroidAutoCatalogPayload(options?: {
  lang?: "fa" | "en";
  queue?: Track[];
}): AutoCatalogSnapshotPayload {
  const lang = options?.lang || detectCurrentAppLang();
  const profile = getListeningProfile();

  const customPls = getCustomPlaylists();
  const findBestCoverAndPage = (trackId: string, preferred?: string, preferredPage?: string) => {
    const cleanPref =
      preferred && !preferred.startsWith("blob:") && !preferred.startsWith("data:") ? preferred : "";
    const reg = registeredTrackLookup.get(trackId);
    let playlistMatch: Track | undefined;
    if (!cleanPref || !preferredPage) {
      for (const pl of customPls) {
        const found = pl.tracks.find((t) => t.id === trackId);
        if (found) {
          playlistMatch = found;
          break;
        }
      }
    }
    const qMatch = (options?.queue || []).find((t) => t.id === trackId);
    const resolvedCover =
      cleanPref ||
      reg?.coverUrl ||
      qMatch?.coverUrl ||
      playlistMatch?.coverUrl ||
      profile.tracks[trackId]?.trackSnapshot?.coverUrl ||
      "";
    const resolvedPage =
      preferredPage || reg?.pageUrl || qMatch?.pageUrl || playlistMatch?.pageUrl || undefined;
    return { resolvedCover, resolvedPage };
  };

  const recentEntries = Object.values(profile.tracks)
    .sort((a, b) => (b.lastPlayedAt || 0) - (a.lastPlayedAt || 0))
    .slice(0, MAX_SECTION_TRACKS)
    .map((stat) => {
      const { resolvedCover, resolvedPage } = findBestCoverAndPage(
        stat.trackId,
        stat.coverUrl || stat.trackSnapshot?.coverUrl,
        stat.trackSnapshot?.pageUrl,
      );
      return toAutoTrackEntry({
        id: stat.trackId,
        title: stat.title,
        titleFa: stat.titleFa,
        artistName: stat.artistName,
        artistNameFa: stat.artistNameFa,
        coverUrl: resolvedCover,
        durationSec: stat.trackSnapshot?.durationSec,
        pageUrl: resolvedPage,
      });
    });

  const homeSeed = [
    ...registeredHomeTracks,
    ...(options?.queue || []),
    ...FALLBACK_TRACKS,
  ];
  const homeEntries = dedupeEntries(homeSeed.map((t) => toAutoTrackEntry(t)), MAX_SECTION_TRACKS);

  const likedEntries = dedupeEntries(
    registeredLikedTracks.map((t) => toAutoTrackEntry(t)),
    MAX_SECTION_TRACKS,
  );

  const replaySummary = getReplaySummary("all", undefined, lang);
  const replayEntries = dedupeEntries(
    replaySummary.topTracks.map((rt) => {
      const { resolvedCover, resolvedPage } = findBestCoverAndPage(rt.trackId, rt.coverUrl);
      return toAutoTrackEntry({
        id: rt.trackId,
        title: rt.title,
        titleFa: rt.titleFa,
        artistName: rt.artistName,
        artistNameFa: rt.artistNameFa,
        coverUrl: resolvedCover,
        pageUrl: resolvedPage,
      });
    }),
    MAX_SECTION_TRACKS,
  );

  const mergedPlaylists = [
    ...customPls.map((pl) => ({
      id: pl.id,
      title: pl.title,
      titleFa: pl.titleFa,
      tracks: pl.tracks,
    })),
    ...FALLBACK_PLAYLISTS.filter((fp) => !customPls.some((cp) => cp.id === fp.id)).map((fp) => ({
      id: fp.id,
      title: fp.title,
      titleFa: fp.titleFa,
      tracks: resolveFallbackPlaylistTracks(fp.coverUrls),
    })),
  ];

  const playlists = mergedPlaylists
    .slice(0, MAX_PLAYLISTS)
    .map((pl): AutoCatalogPlaylistEntry => {
      const tracks = dedupeEntries(pl.tracks.map((t) => toAutoTrackEntry(t)), MAX_PLAYLIST_TRACKS);
      return {
        id: pl.id,
        title: pl.title,
        titleFa: pl.titleFa,
        coverUrl: tracks[0]?.coverUrl,
        tracks,
      };
    });

  return {
    lang,
    authToken: getApiToken() || undefined,
    updatedAt: Date.now(),
    recentTracks: dedupeEntries(recentEntries, MAX_SECTION_TRACKS),
    homeTracks: homeEntries,
    likedTracks: likedEntries,
    replayTracks: replayEntries,
    playlists,
  };
}

export async function syncAndroidAutoCatalogSnapshot(options?: {
  lang?: "fa" | "en";
  queue?: Track[];
  force?: boolean;
}): Promise<void> {
  if (!isAndroidNative()) return;
  const plugin = getNativeMediaSessionPlugin();
  if (!plugin?.syncAutoCatalog) return;

  try {
    const payload = buildAndroidAutoCatalogPayload(options);
    const stableCheck = JSON.stringify({
      lang: payload.lang,
      recentTracks: payload.recentTracks.map((t) => `${t.id}:${t.coverUrl || ""}`),
      homeTracks: payload.homeTracks.map((t) => `${t.id}:${t.coverUrl || ""}`),
      likedTracks: payload.likedTracks.map((t) => t.id),
      replayTracks: payload.replayTracks.map((t) => t.id),
      playlists: payload.playlists.map((p) => `${p.id}:${p.tracks.length}`),
    });
    if (!options?.force && stableCheck === lastDispatchedHash) return;
    lastDispatchedHash = stableCheck;
    await plugin.syncAutoCatalog({ catalogJson: JSON.stringify(payload) });
  } catch {}
}

export function scheduleAndroidAutoCatalogSync(options?: {
  lang?: "fa" | "en";
  queue?: Track[];
}): void {
  if (typeof window === "undefined" || !isAndroidNative()) return;
  if (debounceTimer !== null) {
    window.clearTimeout(debounceTimer);
  }
  debounceTimer = window.setTimeout(() => {
    debounceTimer = null;
    void syncAndroidAutoCatalogSnapshot(options);
  }, 1400);
}

export async function syncAndroidAutoLikeState(trackId: string, liked: boolean): Promise<void> {
  if (!isAndroidNative() || !trackId) return;
  const plugin = getNativeMediaSessionPlugin();
  if (!plugin?.updateLikeState) return;
  try {
    await plugin.updateLikeState({ trackId, liked });
  } catch {}
}
