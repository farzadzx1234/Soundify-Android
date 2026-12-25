"use client";

import { useCallback, useEffect, useState } from "react";
import { externalTracksCache, normalizeTrack } from "./api";
import { isAndroidNative } from "./androidBridge";
import type { Track } from "./types";

export type ConnectedPlatformId = "youtube" | "soundcloud" | "spotify";

export interface ConnectedAccountStatus {
  platform: ConnectedPlatformId;
  signedIn: boolean;
  displayName?: string;
  handle?: string;
  avatarUrl?: string;
}

export interface ConnectedAccountsMap {
  youtube: ConnectedAccountStatus;
  soundcloud: ConnectedAccountStatus;
  spotify: ConnectedAccountStatus;
}

export interface ConnectedPlatformPlaylist {
  id: string;
  externalId: string;
  source: ConnectedPlatformId;
  title: string;
  creator: string;
  coverUrl: string;
  trackCount: number;
  pageUrl: string;
  category?: "personalized" | "library";
  previewCovers?: string[];
}

export interface PlatformSyncStatus {
  ok: boolean;
  authoritative?: boolean;
  count?: number;
  error?: string;
}

interface NativeConnectedAccountsPlugin {
  getConnectedAccountsStatus?: () => Promise<{
    ok?: boolean;
    accounts?: Partial<ConnectedAccountsMap>;
  }>;
  connectAccount?: (options: {
    platform: ConnectedPlatformId;
    lang?: string;
  }) => Promise<{
    ok?: boolean;
    platform?: ConnectedPlatformId;
    signedIn?: boolean;
    accounts?: Partial<ConnectedAccountsMap>;
  }>;
  disconnectAccount?: (options: { platform: ConnectedPlatformId }) => Promise<{
    ok?: boolean;
    platform?: ConnectedPlatformId;
    accounts?: Partial<ConnectedAccountsMap>;
  }>;
  fetchConnectedPlaylists?: (options?: {
    platform?: ConnectedPlatformId | "all";
    force?: boolean;
  }) => Promise<{
    ok?: boolean;
    playlists?: ConnectedPlatformPlaylist[];
    platformStatus?: Partial<Record<ConnectedPlatformId, PlatformSyncStatus>>;
    accounts?: Partial<ConnectedAccountsMap>;
  }>;
  fetchConnectedPlaylistTracks?: (options: {
    platform: ConnectedPlatformId;
    externalId: string;
    pageUrl?: string;
  }) => Promise<{
    ok?: boolean;
    error?: string;
    tracks?: Array<Record<string, unknown>>;
    confirmedEmpty?: boolean;
  }>;
  enrichSpotifyTrackCovers?: (options: {
    trackIds: string[];
  }) => Promise<{
    ok?: boolean;
    covers?: Record<string, string>;
  }>;
}

const ACCOUNTS_CACHE_KEY = "soundify_connected_accounts_v1";
const PLAYLISTS_CACHE_KEY = "soundify_connected_playlists_v1";
const TRACKS_CACHE_PREFIX = "soundify_conn_pl_tracks_v1:";
export const CONNECTED_ACCOUNTS_CHANGED_EVENT = "soundify-connected-accounts-changed";
const AUTO_SYNC_COOLDOWN_MS = 90_000;

const inFlightPlaylistSyncs = new Map<
  string,
  Promise<{
    playlists: ConnectedPlatformPlaylist[];
    accounts: ConnectedAccountsMap;
    platformStatus?: Partial<Record<ConnectedPlatformId, PlatformSyncStatus>>;
  }>
>();
const lastAutoSyncAtByKey = new Map<string, number>();
let accountRevision = 0;
let allConnectedTracksMemCache: { tracks: Track[]; sources: ConnectedPlatformId[] } | null = null;
const trackPrefixes = { youtube: "conn-yt-", soundcloud: "conn-sc-", spotify: "conn-sp-" };

export function invalidateAllConnectedTracksCache(): void {
  allConnectedTracksMemCache = null;
}

export function clearConnectedAccountCache(platform: ConnectedPlatformId): void {
  if (typeof window === "undefined") return;
  accountRevision++;
  allConnectedTracksMemCache = null;
  inFlightPlaylistSyncs.clear();
  lastAutoSyncAtByKey.clear();
  try {
    const storage = window.localStorage;
    const prefix = TRACKS_CACHE_PREFIX + trackPrefixes[platform];
    for (let i = storage.length - 1; i >= 0; i--) {
      const key = storage.key(i);
      if (key?.startsWith(prefix)) storage.removeItem(key);
    }
    writeCachedPlaylists(readCachedPlaylists().filter(p => p.source !== platform));
    writeCachedAccounts({ ...readCachedAccounts(), [platform]: DEFAULT_ACCOUNTS[platform] });
  } catch {}
}

const DEFAULT_ACCOUNTS: ConnectedAccountsMap = {
  youtube: { platform: "youtube", signedIn: false, displayName: "", handle: "", avatarUrl: "" },
  soundcloud: { platform: "soundcloud", signedIn: false, displayName: "", handle: "", avatarUrl: "" },
  spotify: { platform: "spotify", signedIn: false, displayName: "", handle: "", avatarUrl: "" },
};

function getConnectedPlugin(): NativeConnectedAccountsPlugin | null {
  if (typeof window === "undefined") return null;
  const cap = (window as unknown as {
    Capacitor?: { Plugins?: { ConnectedAccounts?: NativeConnectedAccountsPlugin } };
  }).Capacitor;
  return cap?.Plugins?.ConnectedAccounts ?? null;
}

export function isConnectedAccountsNativeAvailable(): boolean {
  return isAndroidNative() && Boolean(getConnectedPlugin()?.getConnectedAccountsStatus);
}

function normalizeAccountsMap(raw?: Partial<ConnectedAccountsMap> | null): ConnectedAccountsMap {
  return {
    youtube: {
      platform: "youtube",
      signedIn: Boolean(raw?.youtube?.signedIn),
      displayName: raw?.youtube?.displayName || "",
      handle: raw?.youtube?.handle || "",
      avatarUrl: raw?.youtube?.avatarUrl || "",
    },
    soundcloud: {
      platform: "soundcloud",
      signedIn: Boolean(raw?.soundcloud?.signedIn),
      displayName: raw?.soundcloud?.displayName || "",
      handle: raw?.soundcloud?.handle || "",
      avatarUrl: raw?.soundcloud?.avatarUrl || "",
    },
    spotify: {
      platform: "spotify",
      signedIn: Boolean(raw?.spotify?.signedIn),
      displayName: raw?.spotify?.displayName || "",
      handle: raw?.spotify?.handle || "",
      avatarUrl: raw?.spotify?.avatarUrl || "",
    },
  };
}

function readCachedAccounts(): ConnectedAccountsMap {
  if (typeof window === "undefined") return DEFAULT_ACCOUNTS;
  try {
    const raw = window.localStorage.getItem(ACCOUNTS_CACHE_KEY);
    if (!raw) return DEFAULT_ACCOUNTS;
    return normalizeAccountsMap(JSON.parse(raw) as Partial<ConnectedAccountsMap>);
  } catch {
    return DEFAULT_ACCOUNTS;
  }
}

function writeCachedAccounts(map: ConnectedAccountsMap): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(ACCOUNTS_CACHE_KEY, JSON.stringify(map));
  } catch {}
}

function readCachedPlaylists(): ConnectedPlatformPlaylist[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(PLAYLISTS_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    if (raw.includes('"secretToken"')) {
      for (const item of parsed) if (item && typeof item === "object") delete item.secretToken;
      writeCachedPlaylists(parsed);
    }
    return parsed as ConnectedPlatformPlaylist[];
  } catch {
    return [];
  }
}

function writeCachedPlaylists(playlists: ConnectedPlatformPlaylist[]): void {
  if (typeof window === "undefined") return;
  allConnectedTracksMemCache = null;
  try {
    window.localStorage.setItem(PLAYLISTS_CACHE_KEY, JSON.stringify(playlists,
      (key, value) => key === "secretToken" ? undefined : value));
  } catch {}
}

export function notifyConnectedAccountsChanged(): void {
  allConnectedTracksMemCache = null;
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(CONNECTED_ACCOUNTS_CHANGED_EVENT));
  }
}

export function hasStaleUniformSpotifyCovers(playlistId: string, tracks: Track[]): boolean {
  if (!playlistId.startsWith("conn-sp-") || tracks.length < 3) return false;
  const nonEmptyCovers = tracks
    .map((t) => (typeof t.coverUrl === "string" ? t.coverUrl.trim() : ""))
    .filter(Boolean);
  if (nonEmptyCovers.length < 3) return false;
  const uniqueCovers = new Set(nonEmptyCovers);
  if (uniqueCovers.size !== 1) return false;
  const single = nonEmptyCovers[0];
  if (single.includes("pickasso.spotifycdn.com") || single.includes("mosaic.scdn.co")) {
    return true;
  }
  const uniqueAlbums = new Set(tracks.map((t) => (t.album || "").trim().toLowerCase()).filter(Boolean));
  return uniqueAlbums.size <= 1 && tracks.length >= 4;
}

export function getCachedConnectedPlaylists(): ConnectedPlatformPlaylist[] {
  return readCachedPlaylists();
}

export function getAllCachedConnectedTracks(): { tracks: Track[]; sources: ConnectedPlatformId[] } {
  if (allConnectedTracksMemCache) return allConnectedTracksMemCache;
  const playlists = readCachedPlaylists();
  const tracks: Track[] = [];
  const sourceSet = new Set<ConnectedPlatformId>();
  const seenIds = new Set<string>();
  for (const pl of playlists) {
    if (!pl?.id) continue;
    const cached = getCachedConnectedPlaylistTracks(pl.id);
    if (cached.length === 0) continue;
    sourceSet.add(pl.source);
    for (const tr of cached) {
      if (!tr?.id || seenIds.has(tr.id)) continue;
      seenIds.add(tr.id);
      tracks.push(tr);
    }
  }
  const result = { tracks, sources: Array.from(sourceSet) };
  allConnectedTracksMemCache = result;
  return result;
}

/**
 * Chunked async reader for all cached connected-platform tracks so parsing dozens of
 * localStorage playlist entries yields between batches and never drops frames on 120Hz screens.
 */
export async function getAllCachedConnectedTracksAsync(
  batchSize = 8,
): Promise<{ tracks: Track[]; sources: ConnectedPlatformId[] }> {
  if (allConnectedTracksMemCache) return allConnectedTracksMemCache;
  const safeBatch = Math.max(1, Math.min(32, Math.floor(batchSize)));
  const playlists = readCachedPlaylists();
  const tracks: Track[] = [];
  const sourceSet = new Set<ConnectedPlatformId>();
  const seenIds = new Set<string>();
  const startRevision = accountRevision;
  for (let i = 0; i < playlists.length; i += safeBatch) {
    const end = Math.min(playlists.length, i + safeBatch);
    for (let j = i; j < end; j++) {
      const pl = playlists[j];
      if (!pl?.id) continue;
      const cached = getCachedConnectedPlaylistTracks(pl.id);
      if (cached.length === 0) continue;
      sourceSet.add(pl.source);
      for (const tr of cached) {
        if (!tr?.id || seenIds.has(tr.id)) continue;
        seenIds.add(tr.id);
        tracks.push(tr);
      }
    }
    if (end < playlists.length) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }
  const result = { tracks, sources: Array.from(sourceSet) };
  if (accountRevision === startRevision) {
    allConnectedTracksMemCache = result;
  }
  return result;
}

export function getCachedConnectedPlaylistTracks(playlistId: string): Track[] {
  if (typeof window === "undefined" || !playlistId) return [];
  try {
    const raw = window.localStorage.getItem(TRACKS_CACHE_PREFIX + playlistId);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const list = parsed as Track[];
    if (hasStaleUniformSpotifyCovers(playlistId, list)) {
      return [];
    }
    return list;
  } catch {
    return [];
  }
}

function saveCachedConnectedPlaylistTracks(playlistId: string, tracks: Track[]): void {
  if (typeof window === "undefined" || !playlistId || tracks.length === 0) return;
  allConnectedTracksMemCache = null;
  try {
    window.localStorage.setItem(TRACKS_CACHE_PREFIX + playlistId, JSON.stringify(tracks.slice(0, 100)));
    const existingPls = readCachedPlaylists();
    const idx = existingPls.findIndex((p) => p.id === playlistId);
    if (idx >= 0) {
      const covers = Array.from(
        new Set(tracks.map((t) => t.coverUrl).filter((u): u is string => Boolean(u && u.startsWith("https://")))),
      ).slice(0, 4);
      if (covers.length > 0) {
        const next = [...existingPls];
        next[idx] = {
          ...next[idx],
          coverUrl: next[idx].coverUrl || covers[0],
          previewCovers: covers,
          trackCount: Math.max(next[idx].trackCount || 0, tracks.length),
        };
        writeCachedPlaylists(next);
      }
    }
  } catch {}
}

export function normalizeConnectedTrackItem(raw: Record<string, unknown>): Track | null {
  const title = typeof raw.title === "string" ? raw.title.trim() : "";
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  if (!title || !id) return null;
  const source =
    typeof raw.source === "string" && (raw.source === "youtube" || raw.source === "soundcloud" || raw.source === "spotify")
      ? raw.source
      : "youtube";
  const accentMap: Record<ConnectedPlatformId, string> = {
    youtube: "#ef4444",
    soundcloud: "#f97316",
    spotify: "#22c55e",
  };
  const artistName = typeof raw.artistName === "string" && raw.artistName.trim() ? raw.artistName.trim() : source;
  const pageUrl = typeof raw.pageUrl === "string" ? raw.pageUrl.trim() : "";
  const coverUrl = typeof raw.coverUrl === "string" ? raw.coverUrl.trim() : "";
  const durationSec = typeof raw.durationSec === "number" && Number.isFinite(raw.durationSec) && raw.durationSec > 0 ? Math.round(raw.durationSec) : 180;
  const explicit = Boolean(raw.explicit);

  const normalized = normalizeTrack({
    id,
    title,
    titleFa: title,
    artistId: `ext-artist-${source}`,
    artistName,
    artistNameFa: artistName,
    artistAvatarColor: accentMap[source],
    album: typeof raw.album === "string" && raw.album.trim() ? raw.album.trim() : source.toUpperCase(),
    albumFa: typeof raw.album === "string" && raw.album.trim() ? raw.album.trim() : source.toUpperCase(),
    genre: source === "youtube" ? "YouTube" : source === "soundcloud" ? "SoundCloud" : "Spotify",
    mood: "Connected",
    durationSec,
    audioUrl: pageUrl,
    coverUrl,
    accentColor: accentMap[source],
    waveform: [],
    hasLyrics: false,
    lyricsSource: "none",
    playsCount: 0,
    likesCount: 0,
    repostsCount: 0,
    likedByMe: false,
    repostedByMe: false,
    source,
    pageUrl,
    isExplicit: explicit,
    explicit,
  });
  externalTracksCache.set(normalized.id, normalized);
  return normalized;
}

export function updateCachedConnectedPlaylistCovers(
  playlistId: string,
  coversByTrackId: Record<string, string>,
): void {
  if (typeof window === "undefined" || !playlistId) return;
  const entries = Object.entries(coversByTrackId).filter(([, u]) => Boolean(u && u.startsWith("https://")));
  if (entries.length === 0) return;
  try {
    const raw = window.localStorage.getItem(TRACKS_CACHE_PREFIX + playlistId);
    if (!raw) return;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return;
    let changed = false;
    const updated = (parsed as Track[]).map((tr) => {
      const spId = tr.id.replace(/^ext-spotify-/, "");
      const nextCover = coversByTrackId[spId] || coversByTrackId[tr.id];
      if (nextCover && nextCover !== tr.coverUrl) {
        changed = true;
        const patched = { ...tr, coverUrl: nextCover };
        externalTracksCache.set(patched.id, patched);
        return patched;
      }
      return tr;
    });
    if (changed) {
      saveCachedConnectedPlaylistTracks(playlistId, updated);
    }
  } catch {}
}

export function playlistArtworkUrls(tracks: Pick<Track, "coverUrl">[], previews: string[] = [], failed = "") {
  const urls = new Set<string>();
  for (const value of [...tracks.map(t => t.coverUrl), ...previews]) {
    const url = value?.trim();
    if (url && url !== failed && /^https:\/\//i.test(url)) urls.add(url);
    if (urls.size === 4) break;
  }
  return Array.from(urls);
}

// A native playlist lookup may fan out to multiple album lookups.
const artworkWaiters: Array<() => void> = [];
let activeArtworkLoads = 0;

export async function loadSpotifyArtwork(pl: ConnectedPlatformPlaylist, failed: string, signal: AbortSignal) {
  const revision = accountRevision;
  if (activeArtworkLoads >= 2) {
    await new Promise<void>(resume => artworkWaiters.push(resume));
  } else {
    activeArtworkLoads++;
  }
  try {
    if (signal.aborted || revision !== accountRevision) return [];
    return await resolveSpotifyArtwork(pl, failed);
  } finally {
    const next = artworkWaiters.shift();
    if (next) next();
    else activeArtworkLoads--;
  }
}

async function resolveSpotifyArtwork(pl: ConnectedPlatformPlaylist, failed: string) {
  const revision = accountRevision;
  let tracks = getCachedConnectedPlaylistTracks(pl.id);
  if (!tracks.length) tracks = (await fetchConnectedPlaylistTracksNative(pl)).tracks;
  if (revision !== accountRevision) return [];
  const existing = playlistArtworkUrls(tracks, pl.previewCovers, failed);
  if (existing.length || !tracks.length) return existing;
  const covers = await enrichSpotifyTrackCoversNative(tracks.slice(0, 8).map(t => t.id));
  if (revision !== accountRevision) return [];
  updateCachedConnectedPlaylistCovers(pl.id, covers);
  return playlistArtworkUrls([], Object.values(covers), failed);
}

export async function enrichSpotifyTrackCoversNative(
  trackIds: string[],
): Promise<Record<string, string>> {
  const plugin = getConnectedPlugin();
  if (!plugin?.enrichSpotifyTrackCovers || trackIds.length === 0) {
    return {};
  }
  const cleanIds = Array.from(
    new Set(
      trackIds
        .map((id) => id.replace(/^ext-spotify-/, "").trim())
        .filter((id) => /^[A-Za-z0-9]{22}$/.test(id)),
    ),
  );
  if (cleanIds.length === 0) return {};
  try {
    const res = await plugin.enrichSpotifyTrackCovers({ trackIds: cleanIds.slice(0, 40) });
    return res?.ok && res.covers ? res.covers : {};
  } catch {
    return {};
  }
}

export async function fetchConnectedAccountsStatusNative(): Promise<ConnectedAccountsMap> {
  const plugin = getConnectedPlugin();
  if (!plugin?.getConnectedAccountsStatus) {
    return readCachedAccounts();
  }
  try {
    const revision = accountRevision;
    const res = await plugin.getConnectedAccountsStatus();
    if (revision !== accountRevision || !res.accounts || res.ok === false) return readCachedAccounts();
    const map = normalizeAccountsMap(res?.accounts);
    writeCachedAccounts(map);
    return map;
  } catch {
    return readCachedAccounts();
  }
}

export async function connectPlatformAccountNative(
  platform: ConnectedPlatformId,
  lang: "fa" | "en" = "fa",
): Promise<{ signedIn: boolean; accounts: ConnectedAccountsMap }> {
  const plugin = getConnectedPlugin();
  if (!plugin?.connectAccount) {
    return { signedIn: false, accounts: readCachedAccounts() };
  }
  const res = await plugin.connectAccount({ platform, lang });
  if (!res.accounts || res.ok === false) throw new Error("Account connection failed");
  const accounts = normalizeAccountsMap(res?.accounts);
  writeCachedAccounts(accounts);
  notifyConnectedAccountsChanged();
  return {
    signedIn: Boolean(res?.signedIn ?? accounts[platform].signedIn),
    accounts,
  };
}

export async function disconnectPlatformAccountNative(
  platform: ConnectedPlatformId,
): Promise<ConnectedAccountsMap> {
  const plugin = getConnectedPlugin();
  if (!plugin?.disconnectAccount) {
    throw new Error("Account service unavailable");
  }
  const res = await plugin.disconnectAccount({ platform });
  if (res.ok !== true || res.accounts?.[platform]?.signedIn !== false) {
    throw new Error("Account disconnection not confirmed");
  }
  const accounts = normalizeAccountsMap(res?.accounts);
  clearConnectedAccountCache(platform);
  writeCachedAccounts(accounts);
  notifyConnectedAccountsChanged();
  return accounts;
}

export function mergeConnectedPlaylistsSafely(
  prev: ConnectedPlatformPlaylist[],
  incoming: ConnectedPlatformPlaylist[],
  accounts: ConnectedAccountsMap,
  requestedScope: ConnectedPlatformId | "all",
  platformStatus?: Partial<Record<ConnectedPlatformId, PlatformSyncStatus>>,
): ConnectedPlatformPlaylist[] {
  const prevById = new Map(prev.map((p) => [p.id, p]));
  const preserveCovers = (inc: ConnectedPlatformPlaylist): ConnectedPlatformPlaylist => {
    const old = prevById.get(inc.id);
    if (!old) return inc;
    return {
      ...inc,
      coverUrl: inc.coverUrl || old.coverUrl || "",
      previewCovers: inc.previewCovers?.length ? inc.previewCovers : old.previewCovers,
      trackCount: inc.trackCount > 0 || platformStatus?.[inc.source]?.authoritative === true ? inc.trackCount : old.trackCount,
    };
  };

  const platforms: ConnectedPlatformId[] = ["youtube", "soundcloud", "spotify"];
  const merged: ConnectedPlatformPlaylist[] = [];

  for (const p of platforms) {
    if (!accounts[p]?.signedIn) {
      continue;
    }
    const prevP = prev.filter((item) => item.source === p);
    if (requestedScope !== "all" && requestedScope !== p) {
      merged.push(...prevP);
      continue;
    }

    const incP = incoming.filter((item) => item.source === p).map(preserveCovers);
    const st = platformStatus?.[p];

    if (incP.length > 0) {
      if (st?.authoritative === false) {
        // Non-authoritative / fallback / partial response: union with previously known playlists so none vanish
        const seen = new Set(incP.map((item) => item.id));
        merged.push(...incP, ...prevP.filter((old) => !seen.has(old.id)));
      } else {
        merged.push(...incP);
      }
      continue;
    }

    // Empty incoming list for a signed-in platform: only wipe if native confirmed an authoritative empty state
    if (st?.ok === true && st?.authoritative === true) {
      continue;
    }
    merged.push(...prevP);
  }

  return merged;
}

export async function fetchConnectedPlaylistsNative(
  platform: ConnectedPlatformId | "all" = "all",
  options?: { force?: boolean },
): Promise<{
  playlists: ConnectedPlatformPlaylist[];
  accounts: ConnectedAccountsMap;
  platformStatus?: Partial<Record<ConnectedPlatformId, PlatformSyncStatus>>;
}> {
  const plugin = getConnectedPlugin();
  if (!plugin?.fetchConnectedPlaylists) {
    const cached = readCachedPlaylists();
    return {
      playlists: platform === "all" ? cached : cached.filter((p) => p.source === platform),
      accounts: readCachedAccounts(),
    };
  }

  const key = platform;
  if (!options?.force) {
    const existing = inFlightPlaylistSyncs.get(key);
    if (existing) return existing;
  }

  const revision = accountRevision;
  const isLatest = (): boolean => inFlightPlaylistSyncs.get(key) === run;
  const run = (async () => {
    const res = await plugin.fetchConnectedPlaylists!({ platform, force: Boolean(options?.force) });
    if (revision !== accountRevision || !isLatest() || !res.accounts || res.ok === false) {
      const cached = readCachedPlaylists();
      return { accounts: readCachedAccounts(), playlists: cached.filter(p => platform === "all" || p.source === platform), platformStatus: undefined };
    }
    const accounts = normalizeAccountsMap(res?.accounts);
    writeCachedAccounts(accounts);
    const rawIncoming = Array.isArray(res?.playlists) ? res.playlists : [];
    const platformStatus = res?.platformStatus;
    const prev = readCachedPlaylists();
    const merged = mergeConnectedPlaylistsSafely(prev, rawIncoming, accounts, platform, platformStatus);
    writeCachedPlaylists(merged);
    if (merged.length > 0) {
      lastAutoSyncAtByKey.set(key, Date.now());
    }
    return {
      playlists: platform === "all" ? merged : merged.filter((p) => p.source === platform),
      accounts,
      platformStatus,
    };
  })().finally(() => {
    if (inFlightPlaylistSyncs.get(key) === run) inFlightPlaylistSyncs.delete(key);
  });

  inFlightPlaylistSyncs.set(key, run);
  return run;
}

export async function fetchConnectedPlaylistTracksNative(
  playlist: Pick<ConnectedPlatformPlaylist, "id" | "externalId" | "source" | "pageUrl">,
): Promise<{ ok: boolean; tracks: Track[]; error?: string }> {
  const plugin = getConnectedPlugin();
  if (!plugin?.fetchConnectedPlaylistTracks) {
    const cached = getCachedConnectedPlaylistTracks(playlist.id);
    return { ok: cached.length > 0, tracks: cached };
  }
  const revision = accountRevision;
  const res = await plugin.fetchConnectedPlaylistTracks({
    platform: playlist.source,
    externalId: playlist.externalId,
    pageUrl: playlist.pageUrl,
  });
  if (revision !== accountRevision) return { ok: false, tracks: [] };
  if (res.ok && res.confirmedEmpty && res.tracks?.length === 0) {
    try { window.localStorage.removeItem(TRACKS_CACHE_PREFIX + playlist.id); } catch {}
    writeCachedPlaylists(readCachedPlaylists().map(p => p.id === playlist.id
      ? { ...p, trackCount: 0, previewCovers: [] } : p));
    return { ok: true, tracks: [] };
  }
  const tracks = Array.isArray(res?.tracks)
    ? res.tracks.map(normalizeConnectedTrackItem).filter((t): t is Track => Boolean(t))
    : [];
  if (tracks.length > 0) {
    saveCachedConnectedPlaylistTracks(playlist.id, tracks);
    return { ok: true, tracks };
  }
  const cached = getCachedConnectedPlaylistTracks(playlist.id);
  if (cached.length > 0) {
    return { ok: true, tracks: cached };
  }
  return {
    ok: Boolean(res?.ok),
    tracks: [],
    error: res?.error,
  };
}

export function useConnectedAccounts(autoSyncPlaylists = false) {
  const [accounts, setAccounts] = useState<ConnectedAccountsMap>(() => readCachedAccounts());
  const [playlists, setPlaylists] = useState<ConnectedPlatformPlaylist[]>(() => readCachedPlaylists());
  const [playlistsLoading, setPlaylistsLoading] = useState(false);
  const [syncBusyPlatform, setSyncBusyPlatform] = useState<ConnectedPlatformId | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const hasAnyConnected = accounts.youtube.signedIn || accounts.soundcloud.signedIn || accounts.spotify.signedIn;

  const syncPlaylists = useCallback(async (platform: ConnectedPlatformId | "all" = "all", force = false) => {
    if (!isConnectedAccountsNativeAvailable()) return;
    if (!force) {
      const lastAt = lastAutoSyncAtByKey.get(platform) || 0;
      const cachedList = readCachedPlaylists();
      const cachedAccounts = readCachedAccounts();
      const targetPlatforms: ConnectedPlatformId[] =
        platform === "all"
          ? (["youtube", "soundcloud", "spotify"] as ConnectedPlatformId[]).filter((p) => cachedAccounts[p]?.signedIn)
          : cachedAccounts[platform]?.signedIn
            ? [platform]
            : [];
      const allHaveCached =
        targetPlatforms.length > 0 &&
        targetPlatforms.every((p) => cachedList.some((pl) => pl.source === p));
      if (allHaveCached && Date.now() - lastAt < AUTO_SYNC_COOLDOWN_MS) {
        setPlaylists(cachedList.filter((p) => cachedAccounts[p.source]?.signedIn));
        return;
      }
    }
    setPlaylistsLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetchConnectedPlaylistsNative(platform, { force });
      setAccounts(res.accounts);
      const currentList = readCachedPlaylists().filter((p) => res.accounts[p.source]?.signedIn);
      setPlaylists(currentList);

      // Surface non-destructive error notice only if a signed-in platform failed with zero playlists
      if (res.platformStatus) {
        const failedEmpty = (["youtube", "soundcloud", "spotify"] as ConnectedPlatformId[]).find((p) => {
          const st = res.platformStatus?.[p];
          return (
            res.accounts[p]?.signedIn &&
            st &&
            st.ok === false &&
            !currentList.some((pl) => pl.source === p) &&
            Boolean(st.error)
          );
        });
        if (failedEmpty) {
          setErrorMsg(res.platformStatus[failedEmpty]?.error || null);
        }
      }

      const missingCovers = currentList
        .filter((p) => (platform === "all" || p.source === platform) &&
          (force || (p.source !== "spotify" && (!p.coverUrl || !p.previewCovers?.length) && getCachedConnectedPlaylistTracks(p.id).length === 0)))
        .slice(0, 4);
      if (missingCovers.length > 0) {
        void Promise.allSettled(
          missingCovers.map((pl) => fetchConnectedPlaylistTracksNative(pl)),
        ).then(() => {
          setPlaylists(readCachedPlaylists());
        });
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to sync connected playlists");
    } finally {
      setPlaylistsLoading(false);
    }
  }, []);

  const refreshStatus = useCallback(async () => {
    const plugin = getConnectedPlugin();
    if (!plugin?.getConnectedAccountsStatus) {
      const cached = readCachedAccounts();
      setAccounts(cached);
      setPlaylists(readCachedPlaylists().filter((p) => cached[p.source]?.signedIn));
      return cached;
    }
    try {
      const next = await fetchConnectedAccountsStatusNative();
      setAccounts(next);
      const anySigned = next.youtube.signedIn || next.soundcloud.signedIn || next.spotify.signedIn;
      if (!anySigned) {
        setPlaylists([]);
        writeCachedPlaylists([]);
      } else {
        setPlaylists(readCachedPlaylists().filter((p) => next[p.source]?.signedIn));
      }
      return next;
    } catch {
      const cached = readCachedAccounts();
      setAccounts(cached);
      setPlaylists(readCachedPlaylists().filter((p) => cached[p.source]?.signedIn));
      return cached;
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const initialTimer =
      typeof window !== "undefined"
        ? window.setTimeout(() => {
            if (cancelled) return;
            void refreshStatus().then((st) => {
              if (!cancelled && autoSyncPlaylists && (st.youtube.signedIn || st.soundcloud.signedIn || st.spotify.signedIn)) {
                void syncPlaylists("all");
              }
            });
          }, 0)
        : null;
    if (typeof window === "undefined") {
      return () => {
        cancelled = true;
      };
    }
    const onChanged = () => {
      void refreshStatus().then((st) => {
        if (!cancelled && autoSyncPlaylists && (st.youtube.signedIn || st.soundcloud.signedIn || st.spotify.signedIn)) {
          void syncPlaylists("all");
        }
      });
    };
    const resume = () => {
      if (autoSyncPlaylists && !document.hidden && navigator.onLine) onChanged();
    };
    window.addEventListener("online", resume);
    document.addEventListener("visibilitychange", resume);
    window.addEventListener(CONNECTED_ACCOUNTS_CHANGED_EVENT, onChanged);
    return () => {
      cancelled = true;
      if (initialTimer !== null) window.clearTimeout(initialTimer);
      window.removeEventListener(CONNECTED_ACCOUNTS_CHANGED_EVENT, onChanged);
      window.removeEventListener("online", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [autoSyncPlaylists, refreshStatus, syncPlaylists]);

  const connectPlatform = useCallback(
    async (platform: ConnectedPlatformId, lang: "fa" | "en" = "fa") => {
      setSyncBusyPlatform(platform);
      setErrorMsg(null);
      try {
        const res = await connectPlatformAccountNative(platform, lang);
        setAccounts(res.accounts);
        if (res.signedIn) {
          await syncPlaylists(platform, true);
        }
        return res;
      } finally {
        setSyncBusyPlatform(null);
      }
    },
    [syncPlaylists],
  );

  const disconnectPlatform = useCallback(async (platform: ConnectedPlatformId) => {
    setSyncBusyPlatform(platform);
    try {
      const next = await disconnectPlatformAccountNative(platform);
      setAccounts(next);
      setPlaylists((prev) => prev.filter((p) => p.source !== platform));
      return next;
    } finally {
      setSyncBusyPlatform(null);
    }
  }, []);

  return {
    accounts,
    playlists,
    playlistsLoading,
    syncBusyPlatform,
    errorMsg,
    hasAnyConnected,
    isNativeSupported: isConnectedAccountsNativeAvailable(),
    refreshStatus,
    syncPlaylists,
    connectPlatform,
    disconnectPlatform,
  };
}
