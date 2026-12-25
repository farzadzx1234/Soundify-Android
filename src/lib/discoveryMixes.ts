import { CapacitorHttp } from "@capacitor/core";
import { synthesizeExternalTrack } from "./api";
import type { Track } from "./types";

export const mixes = [
  { id: "world", label: "Deezer · Top Worldwide", labelFa: "ترند جهانی دیزر", feeds: [3155776842] },
  { id: "classic-fa", label: "Persian classics", labelFa: "نوستالژی ایرانی", feeds: [15945526023, 14714321541] },
  { id: "eighties", label: "80s hits", labelFa: "خاطره‌های خارجی ۸۰ میلادی", feeds: [16003997943, 13550803501] },
  { id: "nineties", label: "90s hits", labelFa: "هیت‌های دهه ۹۰ میلادی", feeds: [16109800043, 16058469423] },
  { id: "tens", label: "2010s hits", labelFa: "هیت‌های ۲۰۱۰ تا ۲۰۱۹", feeds: [15034610863, 14878097243] },
  { id: "rock", label: "Classic rock", labelFa: "راک کلاسیک", feeds: [16135738503, 11132727864] },
];

type Song = { id: number; title: string; artist: string; cover: string; duration: number };
type CachedMixRecord = { time: number; songs: Song[] };

const MIX_TTL_MS = 3_600_000;
const memoryMixCache = new Map<string, CachedMixRecord>();
const inFlightMixes = new Map<string, Promise<{ stale: boolean; tracks: Track[] }>>();

function mapSongsToTracks(songs: Song[]): Track[] {
  return songs.map((s) =>
    synthesizeExternalTrack("ext-deezer-" + s.id, {
      source: "deezer",
      album: "Deezer",
      albumFa: "دیزر",
      artistName: s.artist,
      title: s.title,
      coverUrl: s.cover,
      durationSec: s.duration,
      pageUrl: "https://www.deezer.com/track/" + s.id,
    }),
  );
}

function readCachedRecord(id: string): CachedMixRecord | undefined {
  const mem = memoryMixCache.get(id);
  if (mem && mem.songs.length > 0) return mem;
  if (typeof window === "undefined") return undefined;
  try {
    const value = JSON.parse(localStorage.getItem("sf_mix_v1_" + id) || "null");
    if (Array.isArray(value?.songs) && value.songs.length > 0) {
      const record: CachedMixRecord = { time: Number(value.time) || 0, songs: value.songs };
      memoryMixCache.set(id, record);
      return record;
    }
  } catch {}
  return undefined;
}

export function getCachedDiscoveryMix(id: string): { stale: boolean; tracks: Track[] } | null {
  const mix = mixes.find((m) => m.id === id);
  if (!mix) return null;
  const saved = readCachedRecord(id);
  if (!saved) return null;
  const day = Math.floor(Date.now() / 86400000);
  const stale = Date.now() - saved.time > MIX_TTL_MS || Math.floor(saved.time / 86400000) !== day;
  return { stale, tracks: mapSongsToTracks(saved.songs) };
}

export function sequenceMix(sources: Song[][], world: boolean, day: number) {
  const result: Song[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < Math.max(0, ...sources.map((s) => s.length)); i++) {
    for (const list of sources) {
      if (i >= list.length) continue;
      const song = list[(i + (world ? 0 : day)) % list.length];
      const key = (song.artist + "|" + song.title).toLowerCase().trim();
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(song);
      if (result.length === 50) return result;
    }
  }
  return result;
}

async function fetchFeed(id: number): Promise<Song[]> {
  const res = await CapacitorHttp.get({
    url: "https://api.deezer.com/playlist/" + id,
    responseType: "json",
    connectTimeout: 4000,
    readTimeout: 6000,
  });
  const rows = res.data?.tracks?.data;
  if (res.status !== 200 || !Array.isArray(rows)) return [];
  return rows
    .filter((t) => Number.isSafeInteger(t?.id) && t.title && t.artist?.name && t.duration > 30)
    .map((t) => ({
      id: t.id,
      title: t.title,
      artist: t.artist.name,
      cover: t.album?.cover_medium || "",
      duration: t.duration,
    }));
}

async function refreshMixFromNetwork(
  mix: (typeof mixes)[number],
  day: number,
  fallbackSongs: Song[],
): Promise<{ stale: boolean; tracks: Track[] }> {
  const existing = inFlightMixes.get(mix.id);
  if (existing) return existing;

  const task = (async () => {
    const feeds = await Promise.all(mix.feeds.map((feed) => fetchFeed(feed).catch(() => [])));
    const next = sequenceMix(feeds, mix.id === "world", day);
    if (next.length > 0) {
      const record: CachedMixRecord = { time: Date.now(), songs: next };
      memoryMixCache.set(mix.id, record);
      try {
        localStorage.setItem("sf_mix_v1_" + mix.id, JSON.stringify(record));
      } catch {}
      return { stale: false, tracks: mapSongsToTracks(next) };
    }
    return { stale: true, tracks: mapSongsToTracks(fallbackSongs) };
  })().finally(() => {
    inFlightMixes.delete(mix.id);
  });

  inFlightMixes.set(mix.id, task);
  return task;
}

export async function getDiscoveryMix(
  id: string,
  force = false,
  onBackgroundUpdate?: (result: { stale: boolean; tracks: Track[] }) => void,
) {
  const mix = mixes.find((m) => m.id === id);
  if (!mix) return null;
  const saved = readCachedRecord(id);
  const songs = saved?.songs || [];
  const day = Math.floor(Date.now() / 86400000);
  const isExpired =
    !saved || Date.now() - saved.time > MIX_TTL_MS || Math.floor(saved.time / 86400000) !== day;

  // Stale-While-Revalidate: return cached playlist instantaneously and refresh in the background
  // so Explore never stalls on slow or filtered networks.
  if (!force && saved && songs.length > 0) {
    if (isExpired && onBackgroundUpdate) {
      void refreshMixFromNetwork(mix, day, songs).then((updated) => {
        if (!updated.stale) onBackgroundUpdate(updated);
      });
    } else if (isExpired) {
      void refreshMixFromNetwork(mix, day, songs);
    }
    return { stale: false, tracks: mapSongsToTracks(songs) };
  }

  return refreshMixFromNetwork(mix, day, songs);
}

/**
 * Gently warms the first couple of discovery mixes in the background after Explore paints.
 */
export function prefetchDiscoveryMixes(ids: string[] = ["world", "classic-fa"]): void {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;
  for (const id of ids) {
    const cached = getCachedDiscoveryMix(id);
    if (!cached || cached.stale) {
      void getDiscoveryMix(id, false).catch(() => null);
    }
  }
}
