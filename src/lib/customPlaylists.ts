/**
 * User Custom Playlists Store (Spotify-style Online + Offline Persistent Playlists)
 *
 * Works with ALL Soundify track sources: YouTube, SoundCloud, Spotify, Offline Downloads,
 * and Soundify Catalog tracks. Persists locally in localStorage so user playlists are instant,
 * offline-capable, and never lost on app restarts.
 */

import { useSyncExternalStore } from "react";
import { api, extractYouTubeIdClient } from "./api";
import { readNativePlaylistsBackupJson, saveNativePlaylistsBackupJson } from "./mediaExport";
import { areTracksSameIdentity, isDeviceLocalOnlyTrack, type TrackIdentityLike } from "./trackIdentity";
import type { Playlist, Track } from "./types";
import type { PersonalizedMix } from "./listeningPersonalization";

export { areTracksSameIdentity };

const CUSTOM_PLAYLISTS_KEY = "soundify_custom_playlists_v1";
const CUSTOM_PLAYLISTS_EVENT = "soundify-custom-playlists-changed";

export interface CustomPlaylistRecord {
  id: string;
  title: string;
  titleFa: string;
  description: string;
  descriptionFa: string;
  accentColor: string;
  coverBadge?: string;
  sourceUrl?: string;
  cloudPlaylistId?: string;
  createdAt: string;
  updatedAt: string;
  tracks: Track[];
}

const EMPTY_LIST: CustomPlaylistRecord[] = [];
let cachedRawJson: string | null = null;
let cachedParsedList: CustomPlaylistRecord[] = EMPTY_LIST;

function notifyChange(): void {
  cachedRawJson = null;
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(CUSTOM_PLAYLISTS_EVENT));
  }
}

export function isCorruptedOrBlobCover(trackId: string, coverUrl?: string): boolean {
  if (!coverUrl || !coverUrl.trim()) return true;
  if (coverUrl.startsWith("blob:")) return true;
  if (coverUrl.startsWith("data:")) return true;
  if (trackId !== "track-01" && coverUrl === "/covers/track-01.jpg") return true;
  return false;
}

export function sanitizeStoredCoverUrl(track: Track): string {
  if (!isCorruptedOrBlobCover(track.id, track.coverUrl)) {
    return track.coverUrl;
  }
  const ytId = extractYouTubeIdClient(track.pageUrl || track.id);
  if (ytId) {
    return `/api/stream/external-cover?url=${encodeURIComponent(`https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`)}&id=${encodeURIComponent(track.id)}`;
  }
  if (isDeviceLocalOnlyTrack(track)) {
    return "/images/logo-icon.png";
  }
  if (track.id && !track.id.startsWith("ext-")) {
    return `/api/tracks/${track.id}/cover`;
  }
  return "";
}

function isLeftoverAutomatedTestTrack(tr: Track | null | undefined): boolean {
  if (!tr || typeof tr !== "object") return false;
  if (typeof tr.id === "string" && /^ext-youtube-test\d+-/i.test(tr.id)) {
    return true;
  }
  const t = typeof tr.title === "string" ? tr.title.trim() : "";
  const a = typeof tr.artistName === "string" ? tr.artistName.trim() : "";
  return /^Track \d+ Title$/i.test(t) && /^Test Artist \d+$/i.test(a);
}

function readCustomPlaylists(): CustomPlaylistRecord[] {
  if (typeof window === "undefined") return EMPTY_LIST;
  try {
    const raw = window.localStorage.getItem(CUSTOM_PLAYLISTS_KEY) || "";
    if (raw === cachedRawJson && cachedRawJson !== null) {
      return cachedParsedList;
    }
    if (!raw) {
      cachedRawJson = "";
      cachedParsedList = EMPTY_LIST;
      return cachedParsedList;
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      cachedRawJson = raw;
      cachedParsedList = EMPTY_LIST;
      return cachedParsedList;
    }
    let healedAny = false;
    const validRecords: CustomPlaylistRecord[] = [];
    for (const p of parsed) {
      if (
        !p ||
        typeof p !== "object" ||
        typeof p.id !== "string" ||
        typeof p.title !== "string" ||
        !Array.isArray(p.tracks)
      ) {
        continue;
      }
      const cleanedRawTracks = p.tracks.filter((tr: Track) => !isLeftoverAutomatedTestTrack(tr));
      if (cleanedRawTracks.length !== p.tracks.length) {
        healedAny = true;
        if (cleanedRawTracks.length === 0) {
          continue;
        }
      }
      let recordHealed = cleanedRawTracks.length !== p.tracks.length;
      const healedTracks = cleanedRawTracks.map((tr: Track) => {
        if (tr && typeof tr === "object" && isCorruptedOrBlobCover(tr.id, tr.coverUrl)) {
          const fixedCover = sanitizeStoredCoverUrl(tr);
          if (fixedCover !== tr.coverUrl) {
            recordHealed = true;
            healedAny = true;
            return { ...tr, coverUrl: fixedCover };
          }
        }
        return tr;
      });
      validRecords.push(recordHealed ? { ...p, tracks: healedTracks } : (p as CustomPlaylistRecord));
    }
    if (healedAny) {
      try {
        const reserialized = JSON.stringify(validRecords);
        window.localStorage.setItem(CUSTOM_PLAYLISTS_KEY, reserialized);
        cachedRawJson = reserialized;
        cachedParsedList = validRecords;
        try {
          void saveNativePlaylistsBackupJson(reserialized);
        } catch {}
        return cachedParsedList;
      } catch {}
    }
    cachedRawJson = raw;
    cachedParsedList = validRecords;
    return cachedParsedList;
  } catch {
    return EMPTY_LIST;
  }
}

let cloudBackupTimer: ReturnType<typeof setTimeout> | null = null;
let cloudSyncAuthorized = false;

export function sanitizeCustomPlaylistArray(raw: unknown): CustomPlaylistRecord[] {
  if (!Array.isArray(raw)) return [];
  const validRecords: CustomPlaylistRecord[] = [];
  for (const p of raw) {
    if (
      !p ||
      typeof p !== "object" ||
      typeof (p as CustomPlaylistRecord).id !== "string" ||
      typeof (p as CustomPlaylistRecord).title !== "string" ||
      !Array.isArray((p as CustomPlaylistRecord).tracks)
    ) {
      continue;
    }
    const rec = p as CustomPlaylistRecord;
    const cleanedTracks = rec.tracks.filter((tr: Track) => !isLeftoverAutomatedTestTrack(tr));
    if (rec.tracks.length > 0 && cleanedTracks.length === 0) {
      continue;
    }
    const healedTracks = cleanedTracks.map((tr: Track) => {
      if (tr && typeof tr === "object" && isCorruptedOrBlobCover(tr.id, tr.coverUrl)) {
        const fixedCover = sanitizeStoredCoverUrl(tr);
        return fixedCover !== tr.coverUrl ? { ...tr, coverUrl: fixedCover } : tr;
      }
      return tr;
    });
    validRecords.push({ ...rec, tracks: healedTracks });
  }
  return validRecords;
}

export function mergeCustomPlaylistLists(
  baseList: CustomPlaylistRecord[],
  incomingList: CustomPlaylistRecord[],
): CustomPlaylistRecord[] {
  const map = new Map<string, CustomPlaylistRecord>();
  for (const pl of baseList) {
    map.set(pl.id, pl);
  }
  for (const inc of incomingList) {
    const existing = map.get(inc.id);
    if (!existing) {
      map.set(inc.id, inc);
      continue;
    }
    const baseMs = Date.parse(existing.updatedAt || existing.createdAt || "") || 0;
    const incMs = Date.parse(inc.updatedAt || inc.createdAt || "") || 0;
    const primary = incMs >= baseMs ? inc : existing;
    const secondary = incMs >= baseMs ? existing : inc;
    const mergedTracks: Track[] = [...primary.tracks];
    for (const tr of secondary.tracks) {
      if (!tr || !tr.id || mergedTracks.some((u) => areTracksSameIdentity(u, tr))) continue;
      mergedTracks.push(tr);
    }
    map.set(inc.id, { ...primary, tracks: mergedTracks });
  }
  return Array.from(map.values()).sort((a, b) => {
    const tA = Date.parse(a.updatedAt || a.createdAt || "") || 0;
    const tB = Date.parse(b.updatedAt || b.createdAt || "") || 0;
    return tB - tA;
  });
}

function scheduleCustomPlaylistsMirror(serialized: string, list: CustomPlaylistRecord[]): void {
  void saveNativePlaylistsBackupJson(serialized);
  if (!cloudSyncAuthorized) return;
  if (cloudBackupTimer) clearTimeout(cloudBackupTimer);
  cloudBackupTimer = setTimeout(() => {
    cloudBackupTimer = null;
    void api.saveCustomPlaylistsBackup(list).catch(() => {});
  }, 450);
}

function compactPlaylistsForQuota(list: CustomPlaylistRecord[]): CustomPlaylistRecord[] {
  return list.map((pl) => ({
    ...pl,
    tracks: pl.tracks.map((tr) => ({
      ...tr,
      waveform: [],
      coverUrl:
        tr.coverUrl && !tr.coverUrl.startsWith("data:") && !tr.coverUrl.startsWith("blob:") && tr.coverUrl.length <= 512
          ? tr.coverUrl
          : sanitizeStoredCoverUrl({ ...tr, coverUrl: "" }),
    })),
  }));
}

function writeCustomPlaylists(list: CustomPlaylistRecord[]): boolean {
  if (typeof window === "undefined") return false;
  try {
    const serialized = JSON.stringify(list);
    window.localStorage.setItem(CUSTOM_PLAYLISTS_KEY, serialized);
    cachedRawJson = serialized;
    cachedParsedList = list;
    window.dispatchEvent(new Event(CUSTOM_PLAYLISTS_EVENT));
    scheduleCustomPlaylistsMirror(serialized, list);
    return true;
  } catch {
    // QuotaExceededError recovery: strip any oversized data URIs / waveforms and retry once
    try {
      const compacted = compactPlaylistsForQuota(list);
      const serialized = JSON.stringify(compacted);
      window.localStorage.setItem(CUSTOM_PLAYLISTS_KEY, serialized);
      cachedRawJson = serialized;
      cachedParsedList = compacted;
      window.dispatchEvent(new Event(CUSTOM_PLAYLISTS_EVENT));
      scheduleCustomPlaylistsMirror(serialized, compacted);
      return true;
    } catch {
      notifyChange();
      return false;
    }
  }
}

export function importCustomPlaylistsBackupJson(rawJson: string): { restoredCount: number; totalCount: number } {
  try {
    const parsed = JSON.parse(rawJson);
    const incomingRaw = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === "object" && Array.isArray((parsed as { playlists?: unknown[] }).playlists)
        ? (parsed as { playlists: unknown[] }).playlists
        : [];
    const incoming = sanitizeCustomPlaylistArray(incomingRaw);
    if (incoming.length === 0) return { restoredCount: 0, totalCount: readCustomPlaylists().length };
    const current = readCustomPlaylists();
    const merged = mergeCustomPlaylistLists(current, incoming);
    writeCustomPlaylists(merged);
    return { restoredCount: incoming.length, totalCount: merged.length };
  } catch {
    return { restoredCount: 0, totalCount: readCustomPlaylists().length };
  }
}

export async function syncAndRestoreCustomPlaylists(isAuthenticated = false): Promise<CustomPlaylistRecord[]> {
  cloudSyncAuthorized = isAuthenticated;
  const localList = readCustomPlaylists();
  let merged = localList;
  let changed = false;

  try {
    const nativeRaw = await readNativePlaylistsBackupJson();
    if (nativeRaw) {
      const nativeParsed = sanitizeCustomPlaylistArray(JSON.parse(nativeRaw));
      if (nativeParsed.length > 0) {
        const next = mergeCustomPlaylistLists(merged, nativeParsed);
        if (JSON.stringify(next) !== JSON.stringify(merged)) {
          merged = next;
          changed = true;
        }
      }
    }
  } catch {}

  if (isAuthenticated) {
    try {
      const remote = await api.getCustomPlaylistsBackup().catch(() => null);
      if (remote?.ok && Array.isArray(remote.playlists)) {
        const remoteParsed = sanitizeCustomPlaylistArray(remote.playlists);
        const remoteHadFilteredFixture = remoteParsed.length < remote.playlists.length;
        if (remoteParsed.length > 0) {
          const next = mergeCustomPlaylistLists(merged, remoteParsed);
          if (JSON.stringify(next) !== JSON.stringify(merged)) {
            merged = next;
            changed = true;
          }
        }
        // Push cleaned/local playlists up to server if server was missing items or still held test fixtures
        if (merged.length > remoteParsed.length || remoteHadFilteredFixture || changed) {
          void api.saveCustomPlaylistsBackup(merged).catch(() => {});
        }
      }
    } catch {}
  }

  if (changed) {
    writeCustomPlaylists(merged);
  } else if (merged.length > 0) {
    try {
      void saveNativePlaylistsBackupJson(JSON.stringify(merged));
    } catch {}
  }
  return merged;
}

export function subscribeCustomPlaylists(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onLocal = () => onStoreChange();
  const onStorage = (e: StorageEvent) => {
    if (e.key === CUSTOM_PLAYLISTS_KEY) {
      cachedRawJson = null;
      onStoreChange();
    }
  };
  window.addEventListener(CUSTOM_PLAYLISTS_EVENT, onLocal);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(CUSTOM_PLAYLISTS_EVENT, onLocal);
    window.removeEventListener("storage", onStorage);
  };
}

export function useCustomPlaylists(): CustomPlaylistRecord[] {
  return useSyncExternalStore(
    subscribeCustomPlaylists,
    readCustomPlaylists,
    () => EMPTY_LIST,
  );
}

export function getCustomPlaylists(): CustomPlaylistRecord[] {
  return readCustomPlaylists();
}

export function getCustomPlaylistById(id: string): CustomPlaylistRecord | null {
  if (!id) return null;
  return readCustomPlaylists().find((p) => p.id === id) ?? null;
}

export function customRecordToPlaylist(record: CustomPlaylistRecord): Playlist {
  const coverUrls = record.tracks
    .filter((t) => !isCorruptedOrBlobCover(t.id, t.coverUrl))
    .map((t) => t.coverUrl)
    .slice(0, 4);
  const totalDurationSec = record.tracks.reduce(
    (sum, tr) => sum + (Number.isFinite(tr?.durationSec) && tr.durationSec > 0 ? tr.durationSec : 0),
    0,
  );

  return {
    id: record.id,
    title: record.title,
    titleFa: record.titleFa || record.title,
    description: record.description,
    descriptionFa: record.descriptionFa || record.description,
    ownerId: "local-user",
    isFeatured: false,
    accentColor: record.accentColor || "#6366f1",
    coverBadge: record.coverBadge !== undefined ? record.coverBadge : record.title,
    trackCount: record.tracks.length,
    totalDurationSec,
    coverUrls,
    createdAt: record.createdAt,
  };
}

function sanitizeTrackForStorage(track: Track): Track {
  return {
    ...track,
    // Drop non-persistent blob URLs & waveforms so custom playlists stay compact & valid across restarts
    waveform: [],
    coverUrl: sanitizeStoredCoverUrl(track),
  };
}

export function createCustomPlaylist(input: {
  title: string;
  description?: string;
  accentColor?: string;
  coverBadge?: string;
  sourceUrl?: string;
  cloudPlaylistId?: string;
  initialTracks?: Track[];
}): CustomPlaylistRecord {
  const cleanTitle = input.title.trim() || "My Playlist";
  const cleanDesc = (input.description || "").trim();
  const cleanBadge = input.coverBadge !== undefined ? input.coverBadge.trim() : cleanTitle;
  const now = new Date().toISOString();
  const uniqueTracks: Track[] = [];
  for (const tr of input.initialTracks || []) {
    if (!tr || !tr.id || uniqueTracks.some((u) => areTracksSameIdentity(u, tr))) continue;
    uniqueTracks.push(sanitizeTrackForStorage(tr));
  }

  const record: CustomPlaylistRecord = {
    id: `cpl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    title: cleanTitle,
    titleFa: cleanTitle,
    description: cleanDesc,
    descriptionFa: cleanDesc,
    accentColor: input.accentColor || "#6366f1",
    coverBadge: cleanBadge,
    ...(input.sourceUrl ? { sourceUrl: input.sourceUrl } : {}),
    ...(input.cloudPlaylistId ? { cloudPlaylistId: input.cloudPlaylistId } : {}),
    createdAt: now,
    updatedAt: now,
    tracks: uniqueTracks,
  };

  const current = readCustomPlaylists();
  writeCustomPlaylists([record, ...current]);
  return record;
}

export function linkCloudPlaylistToCustom(localId: string, cloudPlaylistId: string): void {
  if (!localId || !cloudPlaylistId) return;
  const current = readCustomPlaylists();
  const idx = current.findIndex((p) => p.id === localId);
  if (idx === -1) return;
  const nextList = [...current];
  nextList[idx] = { ...current[idx], cloudPlaylistId };
  writeCustomPlaylists(nextList);
}

export function updateCustomPlaylist(
  id: string,
  updates: { title?: string; description?: string; accentColor?: string; coverBadge?: string },
): CustomPlaylistRecord | null {
  const current = readCustomPlaylists();
  const idx = current.findIndex((p) => p.id === id);
  if (idx === -1) return null;

  const existing = current[idx];
  const nextTitle = updates.title !== undefined && updates.title.trim() ? updates.title.trim() : existing.title;
  const nextDesc = updates.description !== undefined ? updates.description.trim() : existing.description;
  const nextBadge = updates.coverBadge !== undefined ? updates.coverBadge.trim() : existing.coverBadge;

  const updated: CustomPlaylistRecord = {
    ...existing,
    title: nextTitle,
    titleFa: nextTitle,
    description: nextDesc,
    descriptionFa: nextDesc,
    accentColor: updates.accentColor || existing.accentColor,
    ...(nextBadge !== undefined ? { coverBadge: nextBadge } : {}),
    updatedAt: new Date().toISOString(),
  };

  const nextList = [...current];
  nextList[idx] = updated;
  writeCustomPlaylists(nextList);
  return updated;
}

export function deleteCustomPlaylist(id: string): boolean {
  const current = readCustomPlaylists();
  const next = current.filter((p) => p.id !== id);
  if (next.length === current.length) return false;
  writeCustomPlaylists(next);
  return true;
}

export function reorderCustomPlaylistTracks(
  playlistId: string,
  orderedTracks: Track[],
): CustomPlaylistRecord | null {
  if (!playlistId || !Array.isArray(orderedTracks)) return null;
  const current = readCustomPlaylists();
  const idx = current.findIndex((p) => p.id === playlistId);
  if (idx === -1) return null;
  const existing = current[idx];
  const updated: CustomPlaylistRecord = {
    ...existing,
    updatedAt: new Date().toISOString(),
    tracks: orderedTracks.map(sanitizeTrackForStorage),
  };
  const nextList = [...current];
  nextList[idx] = updated;
  writeCustomPlaylists(nextList);
  return updated;
}

export function isTrackInCustomPlaylist(
  playlist: Pick<CustomPlaylistRecord, "tracks"> | null | undefined,
  track: TrackIdentityLike | null | undefined,
): boolean {
  if (!playlist || !track || !Array.isArray(playlist.tracks)) return false;
  return playlist.tracks.some((t) => areTracksSameIdentity(t, track));
}

export function addTrackToCustomPlaylist(
  playlistId: string,
  track: Track,
): { added: boolean; saved: boolean; alreadyExists?: boolean; playlist: CustomPlaylistRecord | null } {
  const current = readCustomPlaylists();
  const idx = current.findIndex((p) => p.id === playlistId);
  if (idx === -1) return { added: false, saved: false, playlist: null };

  const existing = current[idx];
  const existingTrackIdx = existing.tracks.findIndex((t) => areTracksSameIdentity(t, track));
  if (existingTrackIdx !== -1) {
    // Enrich missing coverUrl/pageUrl on the existing playlist item if incoming copy has better metadata
    const curItem = existing.tracks[existingTrackIdx];
    const sanitizedIncoming = sanitizeTrackForStorage(track);
    const needsCover = isCorruptedOrBlobCover(curItem.id, curItem.coverUrl) && !isCorruptedOrBlobCover(sanitizedIncoming.id, sanitizedIncoming.coverUrl);
    const needsPage = !curItem.pageUrl && Boolean(sanitizedIncoming.pageUrl);
    if (needsCover || needsPage) {
      const nextTracks = [...existing.tracks];
      nextTracks[existingTrackIdx] = {
        ...curItem,
        ...(needsCover ? { coverUrl: sanitizedIncoming.coverUrl } : {}),
        ...(needsPage ? { pageUrl: sanitizedIncoming.pageUrl } : {}),
      };
      const nextList = [...current];
      nextList[idx] = { ...existing, updatedAt: new Date().toISOString(), tracks: nextTracks };
      const saved = writeCustomPlaylists(nextList);
      return { added: false, saved, alreadyExists: true, playlist: nextList[idx] };
    }
    return { added: false, saved: true, alreadyExists: true, playlist: existing };
  }

  const updated: CustomPlaylistRecord = {
    ...existing,
    updatedAt: new Date().toISOString(),
    tracks: [...existing.tracks, sanitizeTrackForStorage(track)],
  };

  const nextList = [...current];
  nextList[idx] = updated;
  const saved = writeCustomPlaylists(nextList);
  if (!saved) {
    return { added: false, saved: false, playlist: existing };
  }

  // Best-effort cloud sync if playlist & track are remote catalog IDs
  if (!playlistId.startsWith("cpl-") && !track.id.startsWith("ext-") && !isDeviceLocalOnlyTrack(track)) {
    void api.addTrackToPlaylist(playlistId, track.id).catch(() => {});
  }
  return { added: true, saved: true, playlist: updated };
}

/**
 * Links an existing server/cloud playlist into the persistent local CustomPlaylists store
 * so users can mix local phone songs (`device-audio-*`, `content://...`) with cloud tracks offline.
 */
export function adoptCloudPlaylistWithTrack(
  cloudPlaylist: Pick<Playlist, "id" | "title" | "titleFa" | "description" | "descriptionFa" | "accentColor" | "coverBadge">,
  existingServerTracks: Track[],
  incomingTrack: Track,
): CustomPlaylistRecord {
  const existing = readCustomPlaylists().find((p) => p.cloudPlaylistId === cloudPlaylist.id);
  if (existing) {
    const res = addTrackToCustomPlaylist(existing.id, incomingTrack);
    return res.playlist ?? existing;
  }

  return createCustomPlaylist({
    title: cloudPlaylist.title || cloudPlaylist.titleFa || "Playlist",
    description: cloudPlaylist.description || cloudPlaylist.descriptionFa || "",
    accentColor: cloudPlaylist.accentColor || "#6366f1",
    coverBadge: cloudPlaylist.coverBadge,
    cloudPlaylistId: cloudPlaylist.id,
    initialTracks: [...existingServerTracks, incomingTrack],
  });
}

export function removeTrackFromCustomPlaylist(
  playlistId: string,
  trackOrId: string | TrackIdentityLike,
): CustomPlaylistRecord | null {
  const current = readCustomPlaylists();
  const idx = current.findIndex((p) => p.id === playlistId);
  if (idx === -1) return null;

  const existing = current[idx];
  const needle: TrackIdentityLike = typeof trackOrId === "string" ? { id: trackOrId } : trackOrId;
  const updated: CustomPlaylistRecord = {
    ...existing,
    updatedAt: new Date().toISOString(),
    tracks: existing.tracks.filter((t) => !(typeof trackOrId === "string" ? t.id === trackOrId : false) && !areTracksSameIdentity(t, needle)),
  };

  const nextList = [...current];
  nextList[idx] = updated;
  writeCustomPlaylists(nextList);
  return updated;
}

export function updateTrackCoverInCustomPlaylist(
  playlistId: string,
  trackId: string,
  coverUrl: string,
): void {
  if (!playlistId || !trackId || !coverUrl || isCorruptedOrBlobCover(trackId, coverUrl)) return;
  const current = readCustomPlaylists();
  const idx = current.findIndex((p) => p.id === playlistId);
  if (idx === -1) return;

  const existing = current[idx];
  let changed = false;
  const nextTracks = existing.tracks.map((tr) => {
    if ((tr.id === trackId || areTracksSameIdentity(tr, { id: trackId })) && isCorruptedOrBlobCover(tr.id, tr.coverUrl)) {
      changed = true;
      return { ...tr, coverUrl };
    }
    return tr;
  });
  if (!changed) return;

  const nextList = [...current];
  nextList[idx] = {
    ...existing,
    updatedAt: new Date().toISOString(),
    tracks: nextTracks,
  };
  writeCustomPlaylists(nextList);
}

export function savePersonalizedMixAsCustomPlaylist(
  mix: PersonalizedMix,
  lang: "fa" | "en" = "fa",
): CustomPlaylistRecord {
  return createCustomPlaylist({
    title: lang === "fa" ? mix.titleFa : mix.title,
    description: lang === "fa" ? mix.subtitleFa : mix.subtitle,
    accentColor: mix.accentColor || "#8b5cf6",
    initialTracks: mix.tracks,
  });
}

export function clearCustomPlaylists(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(CUSTOM_PLAYLISTS_KEY);
    cachedRawJson = "";
    cachedParsedList = EMPTY_LIST;
    window.dispatchEvent(new Event(CUSTOM_PLAYLISTS_EVENT));
  } catch {}
}
