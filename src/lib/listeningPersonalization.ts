import {
  clusterTracksByArtist,
  extractTrueArtist,
  inferArtistStyleFamily,
  type ArtistStyleFamily,
} from "./artistResolver";
import type { Track } from "./types";

const LISTENING_PROFILE_KEY = "soundify_listening_profile_v1";

export interface TrackListenStat {
  trackId: string;
  title: string;
  titleFa?: string;
  artistName: string;
  artistNameFa?: string;
  canonicalArtistKey?: string;
  genre?: string;
  mood?: string;
  coverUrl?: string;
  accentColor?: string;
  plays: number;
  lastPlayedAt: number;
  trackSnapshot?: Track;
}

export interface ListeningProfile {
  tracks: Record<string, TrackListenStat>;
  artists: Record<string, number>;
  genres: Record<string, number>;
  moods: Record<string, number>;
  totalListens: number;
}

export interface PersonalizedMix {
  id: string;
  title: string;
  titleFa: string;
  subtitle: string;
  subtitleFa: string;
  badge: string;
  badgeFa: string;
  accentColor: string;
  coverUrls: string[];
  tracks: Track[];
}

const cachedMixesById = new Map<string, PersonalizedMix>();

export function registerGeneratedMixes(mixes: PersonalizedMix[]): void {
  for (const mix of mixes) {
    cachedMixesById.set(mix.id, mix);
    while (cachedMixesById.size > 40) {
      const oldestKey = cachedMixesById.keys().next().value;
      if (oldestKey === undefined) break;
      cachedMixesById.delete(oldestKey);
    }
  }
}

export function getCachedPersonalizedMix(id: string): PersonalizedMix | null {
  return cachedMixesById.get(id) ?? null;
}

export function createEmptyProfile(): ListeningProfile {
  return {
    tracks: {},
    artists: {},
    genres: {},
    moods: {},
    totalListens: 0,
  };
}

// Some history rows contain only a provider ID. Keep server order, URLs and
// account-specific fields, and recover display metadata from the same track.
export function restoreHistoryMetadata(tracks: Track[]): Track[] {
  let profile: ListeningProfile | undefined;
  return tracks.map((track) => {
    if (track.durationSec > 0 || (track.artistName && track.artistName !== "Artist")) return track;
    profile ??= getListeningProfile();
    const local = profile.tracks[track.id];
    if (local?.trackId !== track.id || !local?.title || local.artistName === "Artist") return track;
    return {
      ...track,
      title: local.title,
      titleFa: local.titleFa || local.title,
      artistName: local.artistName,
      artistNameFa: local.artistNameFa || local.artistName,
      coverUrl: local.coverUrl || track.coverUrl,
      durationSec: local.trackSnapshot?.durationSec || track.durationSec,
    };
  });
}

export function getListeningProfile(): ListeningProfile {
  if (typeof window === "undefined") return createEmptyProfile();
  try {
    const raw = window.localStorage.getItem(LISTENING_PROFILE_KEY);
    if (!raw) return createEmptyProfile();
    const parsed = JSON.parse(raw) as Partial<ListeningProfile>;
    return {
      tracks: parsed.tracks && typeof parsed.tracks === "object" ? parsed.tracks : {},
      artists: parsed.artists && typeof parsed.artists === "object" ? parsed.artists : {},
      genres: parsed.genres && typeof parsed.genres === "object" ? parsed.genres : {},
      moods: parsed.moods && typeof parsed.moods === "object" ? parsed.moods : {},
      totalListens: typeof parsed.totalListens === "number" ? parsed.totalListens : 0,
    };
  } catch {
    return createEmptyProfile();
  }
}

export function saveListeningProfile(profile: ListeningProfile): void {
  if (typeof window === "undefined") return;
  try {
    // Keep most recent 120 tracks and snapshots on most recent 60 tracks
    const entries = Object.entries(profile.tracks);
    if (entries.length > 60) {
      entries.sort((a, b) => (b[1].lastPlayedAt || 0) - (a[1].lastPlayedAt || 0));
      for (let i = 60; i < entries.length; i++) {
        entries[i][1] = { ...entries[i][1], trackSnapshot: undefined };
      }
      if (entries.length > 120) {
        profile.tracks = Object.fromEntries(entries.slice(0, 120));
      } else {
        profile.tracks = Object.fromEntries(entries);
      }
    }
    window.localStorage.setItem(LISTENING_PROFILE_KEY, JSON.stringify(profile));
  } catch {}
}

export function clearListeningProfile(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(LISTENING_PROFILE_KEY);
  } catch {}
}

/**
 * Records a user playback event (>=3s listened) into the local taste graph
 * using cross-platform artist resolution so Spotify/YouTube/SoundCloud plays
 * unify cleanly under the same artist identity.
 */
export function recordListeningEvent(track: Track | null | undefined): ListeningProfile {
  const profile = getListeningProfile();
  if (!track || !track.id) return profile;

  const artistInfo = extractTrueArtist(track);
  const existing = profile.tracks[track.id];

  // Store a compact snapshot without massive base64 or waveforms
  const compactSnapshot: Track = {
    ...track,
    waveform: [],
  };

  profile.tracks[track.id] = {
    trackId: track.id,
    title: track.title || existing?.title || "Track",
    titleFa: track.titleFa || existing?.titleFa,
    artistName: artistInfo.displayName || track.artistName || existing?.artistName || "Artist",
    artistNameFa: artistInfo.displayNameFa || track.artistNameFa || existing?.artistNameFa,
    canonicalArtistKey: artistInfo.canonicalKey,
    genre: track.genre || existing?.genre,
    mood: track.mood || existing?.mood,
    coverUrl: track.coverUrl && !track.coverUrl.startsWith("blob:") ? track.coverUrl : existing?.coverUrl,
    accentColor: track.accentColor || existing?.accentColor,
    plays: (existing?.plays || 0) + 1,
    lastPlayedAt: Date.now(),
    trackSnapshot: compactSnapshot,
  };

  const artistBucket = artistInfo.canonicalKey && artistInfo.canonicalKey !== "unknown"
    ? artistInfo.canonicalKey
    : (track.artistName || "").trim().toLowerCase();
  if (artistBucket) {
    profile.artists[artistBucket] = (profile.artists[artistBucket] || 0) + 1;
  }

  const genreKey = (track.genre || "").trim().toLowerCase();
  if (genreKey && genreKey !== "all" && genreKey !== "external") {
    profile.genres[genreKey] = (profile.genres[genreKey] || 0) + 1;
  }

  const moodKey = (track.mood || "").trim().toLowerCase();
  if (moodKey && moodKey !== "all" && moodKey !== "external") {
    profile.moods[moodKey] = (profile.moods[moodKey] || 0) + 1;
  }

  profile.totalListens += 1;
  saveListeningProfile(profile);
  recordReplayPlay(track);
  return profile;
}

function dedupeTracks(list: Track[]): Track[] {
  const seen = new Set<string>();
  const out: Track[] = [];
  for (const item of list) {
    if (!item || !item.id || seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

export function collectMixCoverUrls(tracks: Track[], max = 4): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tr of tracks) {
    if (!tr || typeof tr.coverUrl !== "string") continue;
    const trimmed = tr.coverUrl.trim();
    if (
      !trimmed ||
      trimmed.startsWith("blob:") ||
      trimmed.startsWith("content:") ||
      (tr.id !== "track-01" && trimmed === "/covers/track-01.jpg")
    ) {
      continue;
    }
    const key = trimmed.includes("/api/stream/external-cover")
      ? (() => {
          const qIdx = trimmed.indexOf("?");
          if (qIdx >= 0) {
            const inner = new URLSearchParams(trimmed.slice(qIdx + 1)).get("url")?.trim();
            if (inner) return inner;
          }
          return trimmed;
        })()
      : trimmed;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
    if (out.length >= max) break;
  }
  return out;
}

function formatArtistSubtitle(tracks: Track[], lang: "fa" | "en"): string {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const t of tracks) {
    const info = extractTrueArtist(t);
    const label = (lang === "fa" ? info.displayNameFa || info.displayName : info.displayName || info.displayNameFa || "").trim();
    const key = info.canonicalKey || label.toLowerCase();
    if (label && !seen.has(key)) {
      seen.add(key);
      names.push(label);
    }
    if (names.length >= 3) break;
  }
  if (names.length === 0) {
    return lang === "fa" ? "گلچین اختصاصی بر اساس سلیقه شما" : "Curated for your listening taste";
  }
  if (lang === "fa") {
    return names.length >= 2 ? `${names.slice(0, 2).join("، ")} و دیگران` : `${names[0]} و آثار مشابه`;
  }
  return names.length >= 2 ? `${names.slice(0, 2).join(", ")} and more` : `${names[0]} & similar vibes`;
}

/**
 * Generates up to 4 Spotify-style personalized playlists derived from actual
 * listening history, cross-platform artist clustering (YouTube/SoundCloud/Spotify),
 * liked tracks, downloaded tracks, and catalog similarity.
 */
export function buildPersonalizedMixes(
  catalogTracks: Track[],
  downloadedTracks: Track[],
  likedTracks: Track[],
  _lang: "fa" | "en" = "fa",
  profileOverride?: ListeningProfile,
  options?: { serverOnly?: boolean },
): PersonalizedMix[] {
  void _lang;
  const serverOnly = Boolean(options?.serverOnly);
  const serverTrackIds = serverOnly ? new Set(catalogTracks.map((tr) => tr.id)) : null;
  const profile = profileOverride ?? getListeningProfile();
  const listenedSnapshots: Track[] = serverOnly
    ? []
    : Object.values(profile.tracks)
        .map((stat) => stat.trackSnapshot)
        .filter((tr): tr is Track => Boolean(tr && tr.id));

  const effectiveDownloaded = serverOnly ? [] : downloadedTracks;
  const effectiveLiked = serverTrackIds
    ? likedTracks.filter((tr) => serverTrackIds.has(tr.id))
    : likedTracks;

  const pool = dedupeTracks([
    ...effectiveLiked,
    ...effectiveDownloaded,
    ...listenedSnapshots,
    ...catalogTracks,
  ]);
  if (pool.length === 0) return [];

  const poolMap = new Map<string, Track>();
  for (const item of pool) {
    poolMap.set(item.id, item);
  }

  const mixes: PersonalizedMix[] = [];
  const listenedStats = Object.values(profile.tracks).sort(
    (a, b) => b.plays - a.plays || b.lastPlayedAt - a.lastPlayedAt,
  );

  // 1. On Repeat Mix — most replayed, liked & downloaded tracks
  const repeatCandidates: Track[] = [];
  for (const stat of listenedStats) {
    if (serverTrackIds && !serverTrackIds.has(stat.trackId)) continue;
    const matched = poolMap.get(stat.trackId);
    if (matched) repeatCandidates.push(matched);
  }
  for (const lt of effectiveLiked) repeatCandidates.push(lt);
  for (const dt of effectiveDownloaded) repeatCandidates.push(dt);

  const onRepeatTracks = dedupeTracks(repeatCandidates).slice(0, 20);
  if (onRepeatTracks.length > 0) {
    mixes.push({
      id: "mix-on-repeat",
      title: "On Repeat",
      titleFa: "پرتکرارهای شما",
      subtitle: formatArtistSubtitle(onRepeatTracks, "en"),
      subtitleFa: formatArtistSubtitle(onRepeatTracks, "fa"),
      badge: "Made For You",
      badgeFa: "ساخته‌شده برای شما",
      accentColor: onRepeatTracks[0].accentColor || "#6366f1",
      coverUrls: collectMixCoverUrls(onRepeatTracks, 4),
      tracks: onRepeatTracks,
    });
  }

  // 2. Smart Cross-Platform Artist Mixes (unites YouTube / SoundCloud / Spotify / Local)
  const artistClusters = clusterTracksByArtist(pool);
  const scoredClusters = artistClusters
    .map((cluster) => {
      let weight = 0;
      for (const tr of cluster.tracks) {
        const stat = profile.tracks[tr.id];
        if (stat) weight += stat.plays * 4;
        if (tr.likedByMe) weight += 5;
        if (downloadedTracks.some((d) => d.id === tr.id)) weight += 3;
      }
      weight += profile.artists[cluster.key] || 0;
      return { cluster, weight };
    })
    .filter((entry) => entry.weight > 0 && entry.cluster.tracks.length >= 1)
    .sort((a, b) => b.weight - a.weight || b.cluster.tracks.length - a.cluster.tracks.length);

  for (const { cluster } of scoredClusters.slice(0, 2)) {
    const artistTitleEn = cluster.displayName;
    const artistTitleFa = cluster.displayNameFa || cluster.displayName;
    const safeSlug = encodeURIComponent(cluster.key).replace(/%/g, "_");
    const tracksForArtist = cluster.tracks.slice(0, 25);

    mixes.push({
      id: `mix-artist-${safeSlug}`,
      title: `${artistTitleEn} Mix`,
      titleFa: `میکس اختصاصی ${artistTitleFa}`,
      subtitle: `Cross-platform picks for ${artistTitleEn}`,
      subtitleFa: `گلچین تمام آثار ${artistTitleFa} از دانلودها و پخش‌های شما`,
      badge: "Artist Mix",
      badgeFa: "میکس خواننده",
      accentColor: tracksForArtist[0]?.accentColor || "#8b5cf6",
      coverUrls: collectMixCoverUrls(tracksForArtist, 4),
      tracks: tracksForArtist,
    });
  }

  // Determine top genre & mood
  const topGenre = Object.entries(profile.genres).sort((a, b) => b[1] - a[1])[0]?.[0];
  const topMood = Object.entries(profile.moods).sort((a, b) => b[1] - a[1])[0]?.[0];

  // 3. Daily Mix 1 — affinity-scored blend uniting favorite cross-platform artists & genres
  const dailyScored = [...pool]
    .map((tr) => {
      let score = 0;
      const info = extractTrueArtist(tr);
      const aKey = info.canonicalKey;
      const g = (tr.genre || "").trim().toLowerCase();
      const m = (tr.mood || "").trim().toLowerCase();
      score += (profile.artists[aKey] || 0) * 5;
      score += (profile.genres[g] || 0) * 3;
      score += (profile.moods[m] || 0) * 2;
      if (profile.tracks[tr.id]) score += 3;
      if (tr.likedByMe) score += 4;
      score += Math.min(3, Math.log10((tr.playsCount || 0) + 1));
      return { tr, score };
    })
    .sort((x, y) => y.score - x.score)
    .map((x) => x.tr);

  const dailyTracks = dedupeTracks(dailyScored).slice(0, 20);
  if (dailyTracks.length > 0) {
    mixes.push({
      id: "mix-daily-1",
      title: "Daily Mix 1",
      titleFa: "میکس روزانه ۱",
      subtitle: formatArtistSubtitle(dailyTracks, "en"),
      subtitleFa: formatArtistSubtitle(dailyTracks, "fa"),
      badge: "Daily Mix",
      badgeFa: "میکس روزانه",
      accentColor: dailyTracks[0].accentColor || "#ec4899",
      coverUrls: collectMixCoverUrls(dailyTracks, 4),
      tracks: dailyTracks,
    });
  }

  // 4. Discovery Mix if fewer than 4 mixes so far
  if (mixes.length < 4 && pool.length >= 4) {
    const moodCandidates = pool.filter((tr) => {
      const m = (tr.mood || "").trim().toLowerCase();
      const g = (tr.genre || "").trim().toLowerCase();
      return (topMood && m === topMood) || (topGenre && g === topGenre);
    });
    const discoveryTracks = dedupeTracks([
      ...moodCandidates.filter((tr) => !profile.tracks[tr.id]),
      ...moodCandidates,
      ...pool.filter((tr) => !onRepeatTracks.some((r) => r.id === tr.id)),
      ...pool,
    ]).slice(0, 20);

    if (discoveryTracks.length > 0) {
      mixes.push({
        id: "mix-discovery",
        title: topGenre ? `${topGenre.toUpperCase()} Discovery` : "Fresh Discovery Mix",
        titleFa: "کشف تازه‌های هم‌سلیقه",
        subtitle: formatArtistSubtitle(discoveryTracks, "en"),
        subtitleFa: formatArtistSubtitle(discoveryTracks, "fa"),
        badge: "Taste Match",
        badgeFa: "هم‌راستا با سلیقه شما",
        accentColor: discoveryTracks[0].accentColor || "#10b981",
        coverUrls: collectMixCoverUrls(discoveryTracks, 4),
        tracks: discoveryTracks,
      });
    }
  }

  const finalMixes = mixes.slice(0, 4);
  registerGeneratedMixes(finalMixes);
  return finalMixes;
}

const WEEKLY_MIXES_CACHE_KEY = "soundify_weekly_mixes_v1";

/** Fast O(1) cache read for Explore initial paint so tab switching never blocks on parsing 100+ playlist caches. */
export function getCachedWeeklyCrossPlatformMixes(
  weekKey: string = getIsoWeekKey(),
  lang: "fa" | "en" = "fa",
): PersonalizedMix[] | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(WEEKLY_MIXES_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { fingerprint?: string; mixes?: PersonalizedMix[] };
    if (
      typeof parsed.fingerprint === "string" &&
      parsed.fingerprint.startsWith(`${weekKey}|`) &&
      parsed.fingerprint.endsWith(`|lang:${lang}`) &&
      Array.isArray(parsed.mixes) &&
      parsed.mixes.length > 0
    ) {
      registerGeneratedMixes(parsed.mixes);
      return parsed.mixes;
    }
  } catch {}
  return null;
}

/** Returns the current ISO week key (e.g. "2026-W52") so Explore mixes rotate once per week. */
export function getIsoWeekKey(date: Date = new Date()): string {
  const utc = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dayNum = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((utc.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${utc.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

function hashSeedString(input: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function seededWeeklyOrder<T>(items: T[], seedKey: string, keyFn: (item: T) => string): T[] {
  return [...items]
    .map((item) => ({ item, rank: hashSeedString(`${seedKey}:${keyFn(item)}`) }))
    .sort((a, b) => a.rank - b.rank)
    .map((entry) => entry.item);
}

function formatPlatformSourceLabel(sources: string[], lang: "fa" | "en"): string {
  const names: string[] = [];
  for (const s of sources) {
    if (s === "spotify") names.push(lang === "fa" ? "اسپاتیفای" : "Spotify");
    else if (s === "youtube") names.push(lang === "fa" ? "یوتیوب" : "YouTube");
    else if (s === "soundcloud") names.push(lang === "fa" ? "ساندکلود" : "SoundCloud");
  }
  if (names.length === 0) return lang === "fa" ? "ساندیفای" : "Soundify";
  return names.join(lang === "fa" ? "، " : ", ");
}

/**
 * Builds up to 4 personalized playlists for Explore combining connected platforms
 * (Spotify, YouTube, SoundCloud cached playlists) with Soundify listening history,
 * rotating deterministically once per ISO week.
 */
export function buildWeeklyCrossPlatformMixes(params: {
  catalogTracks: Track[];
  downloadedTracks: Track[];
  likedTracks: Track[];
  externalTracks: Track[];
  externalSources?: string[];
  lang?: "fa" | "en";
  profileOverride?: ListeningProfile;
  weekKey?: string;
  forceRefresh?: boolean;
  serverOnly?: boolean;
}): PersonalizedMix[] {
  const {
    catalogTracks,
    downloadedTracks,
    likedTracks,
    externalTracks,
    externalSources = [],
    lang = "fa",
    profileOverride,
    weekKey = getIsoWeekKey(),
    forceRefresh = false,
    serverOnly = false,
  } = params;

  const profile = profileOverride ?? getListeningProfile();
  const rawExternal = serverOnly ? [] : externalTracks;
  const effectiveDownloaded = serverOnly ? [] : downloadedTracks;
  const listenedSnapshots: Track[] = serverOnly
    ? []
    : Object.values(profile.tracks)
        .map((stat) => stat.trackSnapshot)
        .filter((tr): tr is Track => Boolean(tr && tr.id));

  const fingerprint = `${weekKey}|ext:${rawExternal.length}|src:${externalSources.join(",")}|dl:${effectiveDownloaded.length}|cat:${catalogTracks.length}|hist:${Object.keys(profile.tracks).length}|lang:${lang}`;

  if (!forceRefresh && typeof window !== "undefined" && !profileOverride) {
    try {
      const raw = window.localStorage.getItem(WEEKLY_MIXES_CACHE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { fingerprint?: string; mixes?: PersonalizedMix[] };
        if (parsed.fingerprint === fingerprint && Array.isArray(parsed.mixes) && parsed.mixes.length > 0) {
          registerGeneratedMixes(parsed.mixes);
          return parsed.mixes;
        }
      }
    } catch {}
  }

  // Deterministic stride sample when connected libraries hold thousands of tracks so
  // clustering stays under ~8ms on mobile CPUs while keeping weekly cache fingerprints exact.
  const MAX_EXTERNAL_SAMPLE = 320;
  const effectiveExternal =
    rawExternal.length > MAX_EXTERNAL_SAMPLE
      ? Array.from({ length: MAX_EXTERNAL_SAMPLE }, (_, i) =>
          rawExternal[Math.floor((i * rawExternal.length) / MAX_EXTERNAL_SAMPLE)],
        )
      : rawExternal;

  const pool = dedupeTracks([
    ...effectiveExternal,
    ...likedTracks,
    ...effectiveDownloaded,
    ...listenedSnapshots,
    ...catalogTracks,
  ]);
  if (pool.length === 0) return [];

  // Score artist affinity across BOTH Soundify plays AND connected platform tracks
  const artistWeight = new Map<string, number>();
  const genreWeight = new Map<string, number>();
  const addWeight = (tr: Track, amount: number) => {
    const aKey = extractTrueArtist(tr).canonicalKey;
    if (aKey) artistWeight.set(aKey, (artistWeight.get(aKey) || 0) + amount);
    const gKey = (tr.genre || "").trim().toLowerCase();
    if (gKey && gKey !== "youtube" && gKey !== "soundcloud" && gKey !== "spotify" && gKey !== "external") {
      genreWeight.set(gKey, (genreWeight.get(gKey) || 0) + amount);
    }
  };
  for (const stat of Object.values(profile.tracks)) {
    const snap = stat.trackSnapshot;
    if (snap) addWeight(snap, stat.plays * 4);
  }
  for (const tr of effectiveExternal) addWeight(tr, 2.5);
  for (const tr of likedTracks) addWeight(tr, 5);
  for (const tr of effectiveDownloaded) addWeight(tr, 3);

  const sourceSummary = formatPlatformSourceLabel(externalSources, lang);
  const mixes: PersonalizedMix[] = [];

  // 1. Weekly Blend (mixes external platforms + Soundify favorites, rotated by weekKey)
  const blendCandidates = dedupeTracks([
    ...seededWeeklyOrder(effectiveExternal, `${weekKey}:blend:ext`, (t) => t.id).slice(0, 14),
    ...seededWeeklyOrder(likedTracks, `${weekKey}:blend:like`, (t) => t.id).slice(0, 6),
    ...seededWeeklyOrder(listenedSnapshots, `${weekKey}:blend:hist`, (t) => t.id).slice(0, 6),
    ...seededWeeklyOrder(effectiveDownloaded, `${weekKey}:blend:dl`, (t) => t.id).slice(0, 6),
    ...seededWeeklyOrder(catalogTracks, `${weekKey}:blend:cat`, (t) => t.id).slice(0, 8),
  ]).slice(0, 22);

  if (blendCandidates.length > 0) {
    mixes.push({
      id: "mix-weekly-blend",
      title: "Weekly Blend",
      titleFa: "میکس هفتگی شما",
      subtitle: effectiveExternal.length > 0 ? `Tuned from ${sourceSummary}` : formatArtistSubtitle(blendCandidates, "en"),
      subtitleFa: effectiveExternal.length > 0 ? `ساخته‌شده از ${sourceSummary} و سلیقه شما` : formatArtistSubtitle(blendCandidates, "fa"),
      badge: `Week ${weekKey.split("-W")[1] || ""}`,
      badgeFa: "بروزرسانی هفتگی",
      accentColor: blendCandidates[0].accentColor || "#10b981",
      coverUrls: collectMixCoverUrls(blendCandidates, 4),
      tracks: blendCandidates,
    });
  }

  // 2. Weekly Top Cross-Platform Artist Mix
  const artistClusters = clusterTracksByArtist(pool);
  const rankedClusters = artistClusters
    .map((cluster) => ({
      cluster,
      score: (artistWeight.get(cluster.key) || 0) + cluster.tracks.length * 0.5,
    }))
    .filter((entry) => entry.score > 0 && entry.cluster.tracks.length >= 2)
    .sort((a, b) => b.score - a.score);

  if (rankedClusters.length > 0) {
    // Rotate among top 3 artists by week so the spotlight refreshes weekly
    const topSlice = rankedClusters.slice(0, Math.min(3, rankedClusters.length));
    const chosenIdx = hashSeedString(`${weekKey}:artist-pick`) % topSlice.length;
    const chosen = topSlice[chosenIdx].cluster;
    const safeSlug = encodeURIComponent(chosen.key).replace(/%/g, "_");
    const artistTracks = seededWeeklyOrder(chosen.tracks, `${weekKey}:artist:${chosen.key}`, (t) => t.id).slice(0, 22);
    const titleEn = chosen.displayName;
    const titleFa = chosen.displayNameFa || chosen.displayName;
    mixes.push({
      id: `mix-weekly-artist-${safeSlug}`,
      title: `${titleEn} Weekly`,
      titleFa: `میکس هفتگی ${titleFa}`,
      subtitle: `Cross-platform picks for ${titleEn}`,
      subtitleFa: `گلچین هفتگی آثار ${titleFa} از منابع متصل`,
      badge: "Artist Mix",
      badgeFa: "میکس خواننده",
      accentColor: artistTracks[0]?.accentColor || "#8b5cf6",
      coverUrls: collectMixCoverUrls(artistTracks, 4),
      tracks: artistTracks,
    });
  }

  // 3. Weekly External Highlights (Spotify / YouTube / SoundCloud synced playlists)
  if (effectiveExternal.length >= 3) {
    const extTracks = seededWeeklyOrder(effectiveExternal, `${weekKey}:ext-spotlight`, (t) => t.id).slice(0, 22);
    mixes.push({
      id: "mix-weekly-external",
      title: `${sourceSummary} Picks`,
      titleFa: `برگزیده ${sourceSummary}`,
      subtitle: `Synced from your ${sourceSummary} listening`,
      subtitleFa: `آهنگ‌های همگام‌شده از ${sourceSummary}`,
      badge: "Synced Taste",
      badgeFa: "سلیقه متصل",
      accentColor: extTracks[0]?.accentColor || "#1db954",
      coverUrls: collectMixCoverUrls(extTracks, 4),
      tracks: extTracks,
    });
  }

  // 4. Weekly Discovery (tracks matching favorite cross-platform artists/genres not heavily played in Soundify)
  const topGenreKey = Array.from(genreWeight.entries()).sort((a, b) => b[1] - a[1])[0]?.[0];
  const topArtistKeys = new Set(rankedClusters.slice(0, 5).map((r) => r.cluster.key));
  const discoveryPool = pool.filter((tr) => {
    const aKey = extractTrueArtist(tr).canonicalKey;
    const gKey = (tr.genre || "").trim().toLowerCase();
    const playedHere = (profile.tracks[tr.id]?.plays || 0) >= 2;
    return !playedHere && (topArtistKeys.has(aKey) || (topGenreKey && gKey === topGenreKey));
  });
  const discoveryTracks = dedupeTracks([
    ...seededWeeklyOrder(discoveryPool, `${weekKey}:discover`, (t) => t.id),
    ...seededWeeklyOrder(pool.filter((t) => !profile.tracks[t.id]), `${weekKey}:discover:fresh`, (t) => t.id),
    ...seededWeeklyOrder(pool, `${weekKey}:discover:all`, (t) => t.id),
  ]).slice(0, 22);

  if (discoveryTracks.length > 0 && mixes.length < 4) {
    mixes.push({
      id: "mix-weekly-discovery",
      title: "Weekly Discovery",
      titleFa: "کشف هفتگی شما",
      subtitle: effectiveExternal.length > 0 ? `Inspired by ${sourceSummary}` : formatArtistSubtitle(discoveryTracks, "en"),
      subtitleFa: effectiveExternal.length > 0 ? `پیشنهادهای تازه بر اساس ${sourceSummary}` : formatArtistSubtitle(discoveryTracks, "fa"),
      badge: "Weekly Refresh",
      badgeFa: "تازه این هفته",
      accentColor: discoveryTracks[0].accentColor || "#6366f1",
      coverUrls: collectMixCoverUrls(discoveryTracks, 4),
      tracks: discoveryTracks,
    });
  }

  const finalMixes = mixes.slice(0, 4);
  registerGeneratedMixes(finalMixes);
  if (typeof window !== "undefined" && !profileOverride) {
    try {
      window.localStorage.setItem(WEEKLY_MIXES_CACHE_KEY, JSON.stringify({ fingerprint, mixes: finalMixes }));
    } catch {}
  }
  return finalMixes;
}

// ==================== Soundify Replay Analytics Engine ====================

export type ReplayPeriod = "month" | "year" | "all";

export interface ReplayTrackEntry {
  trackId: string;
  title: string;
  titleFa?: string;
  artistName: string;
  artistNameFa?: string;
  canonicalArtistKey: string;
  coverUrl?: string;
  accentColor?: string;
  genre?: string;
  plays: number;
  seconds: number;
}

export interface ReplayArtistEntry {
  key: string;
  displayName: string;
  displayNameFa?: string;
  coverUrl?: string;
  plays: number;
  seconds: number;
}

export interface ReplayMonthBucket {
  secondsListened: number;
  playsCount: number;
  tracks: Record<string, ReplayTrackEntry>;
  artists: Record<string, ReplayArtistEntry>;
  genres: Record<string, number>;
}

export interface ReplayLogStore {
  months: Record<string, ReplayMonthBucket>;
}

export interface ReplaySummary {
  period: ReplayPeriod;
  periodLabel: string;
  monthKey?: string;
  totalSeconds: number;
  totalPlays: number;
  uniqueTracks: number;
  uniqueArtists: number;
  topTracks: ReplayTrackEntry[];
  topArtists: ReplayArtistEntry[];
  topGenres: Array<{ genre: string; plays: number }>;
  estimatedFromLegacy: boolean;
}

const REPLAY_STORAGE_KEY = "soundify_replay_log_v1";
export const REPLAY_OPEN_EVENT = "soundify-open-replay";

export function getReplayMonthKey(timestampMs = Date.now()): string {
  const d = new Date(timestampMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

export function getReplayLogStore(): ReplayLogStore {
  if (typeof window === "undefined") return { months: {} };
  try {
    const raw = window.localStorage.getItem(REPLAY_STORAGE_KEY);
    if (!raw) return { months: {} };
    const parsed = JSON.parse(raw) as Partial<ReplayLogStore>;
    return {
      months: parsed.months && typeof parsed.months === "object" ? parsed.months : {},
    };
  } catch {
    return { months: {} };
  }
}

function saveReplayLogStore(store: ReplayLogStore): void {
  if (typeof window === "undefined") return;
  try {
    const monthKeys = Object.keys(store.months).sort((a, b) => b.localeCompare(a));
    if (monthKeys.length > 24) {
      for (const oldKey of monthKeys.slice(24)) {
        delete store.months[oldKey];
      }
    }
    for (const mk of monthKeys.slice(0, 24)) {
      const bucket = store.months[mk];
      if (!bucket) continue;
      const trackEntries = Object.entries(bucket.tracks);
      if (trackEntries.length > 120) {
        trackEntries.sort((a, b) => b[1].seconds - a[1].seconds || b[1].plays - a[1].plays);
        bucket.tracks = Object.fromEntries(trackEntries.slice(0, 120));
      }
    }
    window.localStorage.setItem(REPLAY_STORAGE_KEY, JSON.stringify(store));
  } catch {}
}

function ensureMonthBucket(store: ReplayLogStore, monthKey: string): ReplayMonthBucket {
  if (!store.months[monthKey]) {
    store.months[monthKey] = {
      secondsListened: 0,
      playsCount: 0,
      tracks: {},
      artists: {},
      genres: {},
    };
  }
  return store.months[monthKey];
}

export function recordReplayPlay(track: Track, timestampMs = Date.now()): void {
  if (!track?.id) return;
  const store = getReplayLogStore();
  const mk = getReplayMonthKey(timestampMs);
  const bucket = ensureMonthBucket(store, mk);
  const artistInfo = extractTrueArtist(track);
  const aKey =
    artistInfo.canonicalKey && artistInfo.canonicalKey !== "unknown"
      ? artistInfo.canonicalKey
      : (track.artistName || "unknown").trim().toLowerCase();

  const existingTr = bucket.tracks[track.id];
  bucket.tracks[track.id] = {
    trackId: track.id,
    title: track.title || existingTr?.title || "Track",
    titleFa: track.titleFa || existingTr?.titleFa,
    artistName: artistInfo.displayName || track.artistName || existingTr?.artistName || "Artist",
    artistNameFa: artistInfo.displayNameFa || track.artistNameFa || existingTr?.artistNameFa,
    canonicalArtistKey: aKey,
    coverUrl:
      track.coverUrl && !track.coverUrl.startsWith("blob:") && !track.coverUrl.startsWith("data:")
        ? track.coverUrl
        : existingTr?.coverUrl,
    accentColor: track.accentColor || existingTr?.accentColor,
    genre: track.genre || existingTr?.genre,
    plays: (existingTr?.plays || 0) + 1,
    seconds: existingTr?.seconds || 0,
  };

  if (aKey) {
    const existingArt = bucket.artists[aKey];
    bucket.artists[aKey] = {
      key: aKey,
      displayName: artistInfo.displayName || existingArt?.displayName || track.artistName || "Artist",
      displayNameFa: artistInfo.displayNameFa || existingArt?.displayNameFa || track.artistNameFa,
      coverUrl:
        (track.coverUrl && !track.coverUrl.startsWith("blob:") && !track.coverUrl.startsWith("data:")
          ? track.coverUrl
          : undefined) || existingArt?.coverUrl,
      plays: (existingArt?.plays || 0) + 1,
      seconds: existingArt?.seconds || 0,
    };
  }

  const gKey = (track.genre || "").trim();
  if (gKey && gKey.toLowerCase() !== "all" && gKey.toLowerCase() !== "external") {
    bucket.genres[gKey] = (bucket.genres[gKey] || 0) + 1;
  }

  bucket.playsCount += 1;
  saveReplayLogStore(store);
}

export function recordReplaySeconds(track: Track, deltaSec: number, timestampMs = Date.now()): void {
  if (!track?.id || !Number.isFinite(deltaSec) || deltaSec <= 0) return;
  const clampedSec = Math.min(120, Math.round(deltaSec));
  if (clampedSec <= 0) return;

  const store = getReplayLogStore();
  const mk = getReplayMonthKey(timestampMs);
  const bucket = ensureMonthBucket(store, mk);
  const artistInfo = extractTrueArtist(track);
  const aKey =
    artistInfo.canonicalKey && artistInfo.canonicalKey !== "unknown"
      ? artistInfo.canonicalKey
      : (track.artistName || "unknown").trim().toLowerCase();

  bucket.secondsListened += clampedSec;

  const existingTr = bucket.tracks[track.id];
  bucket.tracks[track.id] = {
    trackId: track.id,
    title: track.title || existingTr?.title || "Track",
    titleFa: track.titleFa || existingTr?.titleFa,
    artistName: artistInfo.displayName || track.artistName || existingTr?.artistName || "Artist",
    artistNameFa: artistInfo.displayNameFa || track.artistNameFa || existingTr?.artistNameFa,
    canonicalArtistKey: aKey,
    coverUrl:
      track.coverUrl && !track.coverUrl.startsWith("blob:") && !track.coverUrl.startsWith("data:")
        ? track.coverUrl
        : existingTr?.coverUrl,
    accentColor: track.accentColor || existingTr?.accentColor,
    genre: track.genre || existingTr?.genre,
    plays: existingTr?.plays || 0,
    seconds: (existingTr?.seconds || 0) + clampedSec,
  };

  if (aKey) {
    const existingArt = bucket.artists[aKey];
    bucket.artists[aKey] = {
      key: aKey,
      displayName: artistInfo.displayName || existingArt?.displayName || track.artistName || "Artist",
      displayNameFa: artistInfo.displayNameFa || existingArt?.displayNameFa || track.artistNameFa,
      coverUrl:
        (track.coverUrl && !track.coverUrl.startsWith("blob:") && !track.coverUrl.startsWith("data:")
          ? track.coverUrl
          : undefined) || existingArt?.coverUrl,
      plays: existingArt?.plays || 0,
      seconds: (existingArt?.seconds || 0) + clampedSec,
    };
  }

  saveReplayLogStore(store);
}

export function getAvailableReplayMonths(storeOverride?: ReplayLogStore): string[] {
  const store = storeOverride ?? getReplayLogStore();
  const cur = getReplayMonthKey();
  const keys = new Set([cur, ...Object.keys(store.months)]);
  return Array.from(keys).sort((a, b) => b.localeCompare(a));
}

export function getReplaySummary(
  period: ReplayPeriod,
  monthKey?: string,
  lang: "fa" | "en" = "fa",
  storeOverride?: ReplayLogStore,
  profileOverride?: ListeningProfile,
): ReplaySummary {
  const store = storeOverride ?? getReplayLogStore();
  const curMonth = monthKey || getReplayMonthKey();
  const curYear = curMonth.slice(0, 4);

  const selectedKeys = Object.keys(store.months).filter((mk) => {
    if (period === "month") return mk === curMonth;
    if (period === "year") return mk.startsWith(`${curYear}-`);
    return true;
  });

  let totalSeconds = 0;
  let totalPlays = 0;
  const trackAgg = new Map<string, ReplayTrackEntry>();
  const artistAgg = new Map<string, ReplayArtistEntry>();
  const genreAgg = new Map<string, number>();

  for (const mk of selectedKeys) {
    const b = store.months[mk];
    if (!b) continue;
    totalSeconds += b.secondsListened || 0;
    totalPlays += b.playsCount || 0;

    for (const tr of Object.values(b.tracks || {})) {
      const prev = trackAgg.get(tr.trackId);
      if (prev) {
        prev.plays += tr.plays;
        prev.seconds += tr.seconds;
        if (!prev.coverUrl && tr.coverUrl) prev.coverUrl = tr.coverUrl;
      } else {
        trackAgg.set(tr.trackId, { ...tr });
      }
    }
    for (const art of Object.values(b.artists || {})) {
      const prev = artistAgg.get(art.key);
      if (prev) {
        prev.plays += art.plays;
        prev.seconds += art.seconds;
        if (!prev.coverUrl && art.coverUrl) prev.coverUrl = art.coverUrl;
      } else {
        artistAgg.set(art.key, { ...art });
      }
    }
    for (const [g, count] of Object.entries(b.genres || {})) {
      genreAgg.set(g, (genreAgg.get(g) || 0) + count);
    }
  }

  let estimatedFromLegacy = false;
  if (totalPlays === 0 && totalSeconds === 0 && (period === "all" || period === "year")) {
    const profile = profileOverride ?? getListeningProfile();
    const legacyTracks = Object.values(profile.tracks || {});
    if (legacyTracks.length > 0) {
      estimatedFromLegacy = true;
      for (const st of legacyTracks) {
        const estPerPlay = Math.max(90, Math.min(320, st.trackSnapshot?.durationSec || 185));
        const estSec = st.plays * estPerPlay;
        totalPlays += st.plays;
        totalSeconds += estSec;
        trackAgg.set(st.trackId, {
          trackId: st.trackId,
          title: st.title,
          titleFa: st.titleFa,
          artistName: st.artistName,
          artistNameFa: st.artistNameFa,
          canonicalArtistKey: st.canonicalArtistKey || st.artistName.trim().toLowerCase() || "unknown",
          coverUrl: st.coverUrl,
          accentColor: st.accentColor,
          genre: st.genre,
          plays: st.plays,
          seconds: estSec,
        });
        const aKey = st.canonicalArtistKey || st.artistName.trim().toLowerCase();
        if (aKey) {
          const prevArt = artistAgg.get(aKey);
          if (prevArt) {
            prevArt.plays += st.plays;
            prevArt.seconds += estSec;
          } else {
            artistAgg.set(aKey, {
              key: aKey,
              displayName: st.artistName,
              displayNameFa: st.artistNameFa,
              coverUrl: st.coverUrl,
              plays: st.plays,
              seconds: estSec,
            });
          }
        }
        if (st.genre) {
          genreAgg.set(st.genre, (genreAgg.get(st.genre) || 0) + st.plays);
        }
      }
    }
  }

  const topTracks = Array.from(trackAgg.values())
    .sort((a, b) => b.seconds - a.seconds || b.plays - a.plays)
    .slice(0, 8);

  const topArtists = Array.from(artistAgg.values())
    .sort((a, b) => b.seconds - a.seconds || b.plays - a.plays)
    .slice(0, 6);

  const topGenres = Array.from(genreAgg.entries())
    .map(([genre, plays]) => ({ genre, plays }))
    .sort((a, b) => b.plays - a.plays)
    .slice(0, 5);

  const periodLabel =
    period === "month"
      ? curMonth
      : period === "year"
        ? lang === "fa"
          ? `سال ${curYear}`
          : `${curYear} Replay`
        : lang === "fa"
          ? "کل تاریخچه"
          : "All-Time Replay";

  return {
    period,
    periodLabel,
    monthKey: curMonth,
    totalSeconds,
    totalPlays,
    uniqueTracks: trackAgg.size,
    uniqueArtists: artistAgg.size,
    topTracks,
    topArtists,
    topGenres,
    estimatedFromLegacy,
  };
}

export function openReplayModal(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(REPLAY_OPEN_EVENT));
}

// ==================== Taste-Weighted Home Personalization ====================

export interface UserTasteProfile {
  artistScores: Record<string, number>;
  styleScores: Record<string, number>;
  moodScores: Record<string, number>;
  topStyle: ArtistStyleFamily | null;
  topArtists: Array<{ key: string; displayName: string; score: number }>;
  playedTrackIds: Set<string>;
  totalListens: number;
}

const STYLE_LABELS_MAP: Record<Exclude<ArtistStyleFamily, "unknown">, { en: string; fa: string; query: string }> = {
  "persian-rap": { en: "Persian Rap", fa: "رپ فارسی", query: "رپ فارسی جدید" },
  "persian-pop": { en: "Persian Pop", fa: "پاپ فارسی", query: "آهنگ پاپ فارسی جدید" },
  "persian-traditional": { en: "Persian Traditional", fa: "موسیقی سنتی", query: "آهنگ سنتی ایرانی" },
  hiphop: { en: "Hip-Hop & Rap", fa: "هیپ‌هاپ و رپ", query: "new hip hop rap hits" },
  pop: { en: "Pop Hits", fa: "پاپ محبوب", query: "new pop hits" },
  rock: { en: "Rock & Alternative", fa: "راک و آلترناتیو", query: "best rock alternative songs" },
  electronic: { en: "Electronic", fa: "الکترونیک", query: "electronic house hits" },
  rnb: { en: "R&B & Soul", fa: "آر اند بی", query: "rnb soul hits" },
  acoustic: { en: "Acoustic & Chill", fa: "آکوستیک", query: "acoustic chill songs" },
  classical: { en: "Classical", fa: "کلاسیک", query: "classical instrumental music" },
  "turkish-pop": { en: "Turkish Pop", fa: "پاپ ترکی", query: "türkçe pop yeni" },
};

export function getStyleLabel(
  style: ArtistStyleFamily | null | undefined,
  lang: "fa" | "en",
): string {
  if (!style || style === "unknown") return lang === "fa" ? "پیشنهاد ویژه شما" : "Picked For You";
  return lang === "fa" ? STYLE_LABELS_MAP[style].fa : STYLE_LABELS_MAP[style].en;
}

export function getStyleDiscoveryQuery(style: ArtistStyleFamily | null | undefined, topArtistName?: string): string {
  if (topArtistName && topArtistName.trim().length >= 2) {
    return `${topArtistName.trim()} similar artists mix`;
  }
  if (style && style !== "unknown") {
    return STYLE_LABELS_MAP[style].query;
  }
  return "popular music hits";
}

export function classifyTasteStyleFromTrack(track: Partial<Track>): ArtistStyleFamily {
  const artistFamily = inferArtistStyleFamily(track.artistName || "", track.title);
  if (artistFamily !== "unknown") return artistFamily;

  const g = (track.genre || "").toLowerCase().trim();
  const isPersian = /[\u0600-\u06FF]/.test(`${track.title || ""} ${track.titleFa || ""} ${track.artistName || ""} ${track.artistNameFa || ""}`);
  if (g && g !== "all" && g !== "external" && g !== "other" && g !== "unknown") {
    if (/persian\s*rap|رپ\s*فارسی/i.test(g)) return "persian-rap";
    if (/rap|hip[\s/-]?hop|trap|drill|رپ|هیپ/i.test(g)) return isPersian ? "persian-rap" : "hiphop";
    if (/traditional|sonati|سنتی|اصیل/i.test(g)) return "persian-traditional";
    if (/classical|کلاسیک/i.test(g)) return isPersian ? "persian-traditional" : "classical";
    if (/rock|metal|alternative|راک|متال/i.test(g)) return "rock";
    if (/edm|electronic|house|techno|الکترونیک/i.test(g)) return "electronic";
    if (/r&b|rnb|soul|jazz|سول|جز/i.test(g)) return "rnb";
    if (/acoustic|folk|آکوستیک/i.test(g)) return "acoustic";
    if (/turkish|türkçe|ترکی/i.test(g)) return "turkish-pop";
    if (/persian\s*pop|پاپ\s*فارسی/i.test(g)) return "persian-pop";
    if (/pop|dance|پاپ/i.test(g)) return isPersian ? "persian-pop" : "pop";
  }
  return "unknown";
}

/**
 * Computes a weighted taste profile from both play-count history and Replay listening duration.
 */
export function computeUserTasteProfile(
  profile: ListeningProfile,
  replayStore?: ReplayLogStore,
): UserTasteProfile {
  const artistScores: Record<string, number> = {};
  const artistDisplay = new Map<string, string>();
  const styleScores: Record<string, number> = {};
  const moodScores: Record<string, number> = {};
  const playedTrackIds = new Set<string>();
  let totalListens = Math.max(0, profile.totalListens || 0);

  for (const stat of Object.values(profile.tracks || {})) {
    if (!stat || !stat.trackId) continue;
    playedTrackIds.add(stat.trackId);
    const weight = Math.max(1, stat.plays || 1);
    const aKey = stat.canonicalArtistKey || extractTrueArtist({
      title: stat.title || "",
      titleFa: stat.titleFa || stat.title || "",
      artistName: stat.artistName || "",
      artistNameFa: stat.artistNameFa || stat.artistName || "",
    }).canonicalKey;
    if (aKey && aKey !== "unknown") {
      artistScores[aKey] = (artistScores[aKey] || 0) + weight * 3;
      if (!artistDisplay.has(aKey) && stat.artistName) {
        artistDisplay.set(aKey, stat.artistName);
      }
    }
    const style = classifyTasteStyleFromTrack({
      title: stat.title,
      titleFa: stat.titleFa,
      artistName: stat.artistName,
      artistNameFa: stat.artistNameFa,
      genre: stat.genre,
    });
    if (style !== "unknown") {
      styleScores[style] = (styleScores[style] || 0) + weight * 4;
    }
    const mKey = (stat.mood || "").trim().toLowerCase();
    if (mKey && mKey !== "all" && mKey !== "external") {
      moodScores[mKey] = (moodScores[mKey] || 0) + weight * 2;
    }
  }

  // Boost from Replay listening seconds when available (1 play ~ 180s)
  if (replayStore?.months) {
    for (const bucket of Object.values(replayStore.months)) {
      totalListens = Math.max(totalListens, bucket.playsCount || 0);
      for (const tr of Object.values(bucket.tracks || {})) {
        if (!tr?.trackId) continue;
        playedTrackIds.add(tr.trackId);
        const durationWeight = Math.min(8, Math.max(0.5, (tr.seconds || 0) / 180));
        if (tr.canonicalArtistKey && tr.canonicalArtistKey !== "unknown") {
          artistScores[tr.canonicalArtistKey] = (artistScores[tr.canonicalArtistKey] || 0) + durationWeight * 2;
          if (!artistDisplay.has(tr.canonicalArtistKey) && tr.artistName) {
            artistDisplay.set(tr.canonicalArtistKey, tr.artistName);
          }
        }
        const style = classifyTasteStyleFromTrack({
          title: tr.title,
          titleFa: tr.titleFa,
          artistName: tr.artistName,
          artistNameFa: tr.artistNameFa,
          genre: tr.genre,
        });
        if (style !== "unknown") {
          styleScores[style] = (styleScores[style] || 0) + durationWeight * 3;
        }
      }
    }
  }

  const topStyleEntry = Object.entries(styleScores).sort((a, b) => b[1] - a[1])[0];
  const topStyle = topStyleEntry ? (topStyleEntry[0] as ArtistStyleFamily) : null;

  const topArtists = Object.entries(artistScores)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([key, score]) => ({
      key,
      displayName: artistDisplay.get(key) || key,
      score,
    }));

  return {
    artistScores,
    styleScores,
    moodScores,
    topStyle,
    topArtists,
    playedTrackIds,
    totalListens,
  };
}

/**
 * Scores a candidate track against the user's weighted listening style, artist affinity, mood, and likes.
 */
export function scoreTrackForUserTaste(track: Track, taste: UserTasteProfile): number {
  let score = 0;
  const info = extractTrueArtist(track);
  const style = classifyTasteStyleFromTrack(track);
  const moodKey = (track.mood || "").trim().toLowerCase();

  if (style !== "unknown" && taste.styleScores[style]) {
    score += taste.styleScores[style] * 2.5;
  }
  if (info.canonicalKey && taste.artistScores[info.canonicalKey]) {
    score += taste.artistScores[info.canonicalKey] * 2.0;
  }
  if (moodKey && taste.moodScores[moodKey]) {
    score += taste.moodScores[moodKey] * 1.2;
  }
  if (track.likedByMe) score += 8;
  // Subtle novelty boost for fresh unplayed tracks inside the user's favorite style
  if (style !== "unknown" && style === taste.topStyle && !taste.playedTrackIds.has(track.id)) {
    score += 10;
  }
  score += Math.min(4, Math.log10((track.playsCount || 0) + 1));
  return score;
}

/**
 * Picks the personalized Home Hero spotlight track for logged-in users with listening history.
 */
export function pickPersonalizedHeroTrack(
  catalogTracks: Track[],
  taste: UserTasteProfile,
  fallbackTrack: Track | null,
): Track | null {
  if (!catalogTracks.length) return fallbackTrack;
  if (taste.totalListens < 2 || (Object.keys(taste.styleScores).length === 0 && Object.keys(taste.artistScores).length === 0)) {
    return fallbackTrack;
  }
  const scored = catalogTracks
    .map((tr) => ({ tr, score: scoreTrackForUserTaste(tr, taste) }))
    .sort((a, b) => b.score - a.score);
  return scored[0]?.score > 0 ? scored[0].tr : fallbackTrack;
}

