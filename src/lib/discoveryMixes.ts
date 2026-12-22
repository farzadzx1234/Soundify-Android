import { CapacitorHttp } from "@capacitor/core";
import { synthesizeExternalTrack } from "./api";

export const mixes = [
  { id: "world", label: "Deezer · Top Worldwide", labelFa: "ترند جهانی دیزر", feeds: [3155776842] },
  { id: "classic-fa", label: "Persian classics", labelFa: "نوستالژی ایرانی", feeds: [15945526023, 14714321541] },
  { id: "eighties", label: "80s hits", labelFa: "خاطره‌های خارجی ۸۰ میلادی", feeds: [16003997943,13550803501] },
  { id: "nineties", label: "90s hits", labelFa: "هیت‌های دهه ۹۰ میلادی", feeds: [16109800043,16058469423] },
  { id: "tens", label: "2010s hits", labelFa: "هیت‌های ۲۰۱۰ تا ۲۰۱۹", feeds: [15034610863,14878097243] },
  { id: "rock", label: "Classic rock", labelFa: "راک کلاسیک", feeds: [16135738503,11132727864] },
];

type Song = { id: number; title: string; artist: string; cover: string; duration: number };

export function sequenceMix(sources: Song[][], world: boolean, day: number) {
  const result: Song[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < Math.max(0, ...sources.map(s => s.length)); i++) {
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
  const res = await CapacitorHttp.get({ url: "https://api.deezer.com/playlist/" + id,
    responseType: "json", connectTimeout: 7000, readTimeout: 10000 });
  const rows = res.data?.tracks?.data;
  if (res.status !== 200 || !Array.isArray(rows)) return [];
  return rows.filter(t => Number.isSafeInteger(t?.id) && t.title && t.artist?.name && t.duration > 30)
    .map(t => ({ id: t.id, title: t.title, artist: t.artist.name,
      cover: t.album?.cover_medium || "", duration: t.duration }));
}

export async function getDiscoveryMix(id: string, force = false) {
  const mix = mixes.find(m => m.id === id);
  if (!mix) return null;
  const key = "sf_mix_v1_" + id;
  let saved: { time: number; songs: Song[] } | undefined;
  try {
    const value = JSON.parse(localStorage.getItem(key) || "null");
    if (Array.isArray(value?.songs) && value.songs.length) saved = value;
  } catch {}
  let songs = saved?.songs || [];
  let stale = false;
  const day = Math.floor(Date.now() / 86400000);
  if (force || !saved || Date.now() - saved.time > 3600000 || Math.floor(saved.time / 86400000) !== day) {
    const feeds = await Promise.all(mix.feeds.map(feed => fetchFeed(feed).catch(() => [])));
    const next = sequenceMix(feeds, id === "world", day);
    if (next.length) {
      songs = next;
      try { localStorage.setItem(key, JSON.stringify({ time: Date.now(), songs })); } catch {}
    } else stale = true;
  }
  return { stale, tracks: songs.map(s => synthesizeExternalTrack("ext-deezer-" + s.id, {
    source: "deezer", album: "Deezer", albumFa: "دیزر", artistName: s.artist, title: s.title, coverUrl: s.cover,
    durationSec: s.duration, pageUrl: "https://www.deezer.com/track/" + s.id,
  })) };
}
