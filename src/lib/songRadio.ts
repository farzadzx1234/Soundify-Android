import { api, isExternalTrack, normalizeTrack } from "./api";
import {
  canonicalizeArtistString,
  inferArtistStyleFamily,
  splitTrackArtists,
  type ArtistStyleFamily,
} from "./artistResolver";
import { hasMismatchedVersionQualifier } from "./externalFallbackMatcher";
import { extractCleanTitleAndArtist } from "./lyricsCleaner";
import { areTracksSameIdentity } from "./trackIdentity";
import type { Track } from "./types";
import {
  fetchTrackRadioDirect,
  isYouTubeDirectAvailable,
  searchYouTubeArtistTracks,
  searchYouTubeDirect,
} from "./youtubeDirect";

const GENERIC_GENRE_RE = /^(?:local|other|unknown|music|general|youtube|youtube stream|soundcloud|soundcloud stream|spotify|apple|deezer)$/i;
const GENERIC_ARTIST_RE = /^(?:spotify|spotify\s*artist|artist|youtube|soundcloud|apple\s*music|deezer|local\s*audio|فایل\s*صوتی)$/i;
const PERSIAN_SCRIPT_RE = /[\u0600-\u06FF]/;

type RadioStyleFamily = ArtistStyleFamily;

function cleanArtistKey(track: Partial<Track>): string {
  const split = splitTrackArtists(track.artistName || "", track.title || "");
  if (split.length > 0) {
    return canonicalizeArtistString(split[0]);
  }
  const raw = (track.artistName || "").toLowerCase().replace(/\b(?:feat\.?|ft\.?|featuring|with)\b.*$/i, "");
  return raw
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function classifyTrackStyleFamily(track: Partial<Track>): RadioStyleFamily {
  const g = (track.genre || "").toLowerCase().trim();
  const m = (track.mood || "").toLowerCase().trim();
  const meta = `${g} ${m} ${(track.album || "").toLowerCase()} ${(track.title || "").toLowerCase()}`;
  const isPersian =
    PERSIAN_SCRIPT_RE.test(`${track.title || ""} ${track.titleFa || ""} ${track.artistName || ""} ${track.artistNameFa || ""}`) ||
    /persian|iran|farsi|فارسی|ایرانی/.test(meta);

  if (!GENERIC_GENRE_RE.test(g)) {
    if (/(?:rap|hip[\s/-]?hop|trap|drill|grime|رپ|هیپ\s*هاپ|ترپ)/i.test(g) || /(?:persian rap|french rap|رپ فارسی)/i.test(meta)) {
      return isPersian ? "persian-rap" : "hiphop";
    }
    if (/(?:traditional|sonati|classical|dastgah|سنتی|کلاسیک|دستگاه|موسیقی اصیل)/i.test(g)) {
      return isPersian ? "persian-traditional" : "classical";
    }
    if (/(?:rock|metal|punk|grunge|alternative|indie rock|راک|متال)/i.test(g)) {
      return "rock";
    }
    if (/(?:edm|electronic|house|techno|trance|dubstep|synth|الکترونیک|هاوس|تکنو)/i.test(g)) {
      return "electronic";
    }
    if (/(?:r&b|rnb|soul|funk|jazz|blues|سول|جز)/i.test(g)) {
      return "rnb";
    }
    if (/(?:acoustic|folk|country|ballad|آکوستیک|فولک)/i.test(g)) {
      return "acoustic";
    }
    if (/(?:turkish|türkçe|ترکی)/i.test(g)) {
      return "turkish-pop";
    }
    if (/(?:persian pop|pop|dance|پاپ)/i.test(g)) {
      return isPersian ? "persian-pop" : "pop";
    }
  }

  // Fallback to known artist taxonomy when external tracks lack genre tags
  const inferred = inferArtistStyleFamily(track.artistName || "", track.title);
  if (inferred !== "unknown") {
    return inferred;
  }

  if (/(?:persian rap|رپ فارسی)/i.test(meta)) {
    return "persian-rap";
  }
  if (isPersian && /(?:pop|sad|romantic|love|عاشقانه|شاد|غمگین)/i.test(meta)) {
    return "persian-pop";
  }
  return "unknown";
}

function areRadioArtistsRelated(seed: Track, cand: Track): boolean {
  const clean = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
  const sA = clean(seed.artistName || "");
  const cA = clean(cand.artistName || "");
  if (!sA || !cA || GENERIC_ARTIST_RE.test(sA) || GENERIC_ARTIST_RE.test(cA)) return false;
  if (sA === cA || cA.includes(sA) || sA.includes(cA)) return true;
  const sFa = clean(seed.artistNameFa || "");
  const cFa = clean(cand.artistNameFa || "");
  return Boolean(sFa && cFa && (sFa === cFa || cFa.includes(sFa) || sFa.includes(cFa)));
}

function isGenreCompatible(seed: Track, seedFamily: RadioStyleFamily, cand: Track): boolean {
  if (areRadioArtistsRelated(seed, cand)) return true;

  const candFamily = classifyTrackStyleFamily(cand);
  const seedPersian = PERSIAN_SCRIPT_RE.test(`${seed.title || ""} ${seed.titleFa || ""} ${seed.artistNameFa || ""}`) || seedFamily.startsWith("persian-");
  const candPersian = PERSIAN_SCRIPT_RE.test(`${cand.title || ""} ${cand.titleFa || ""} ${cand.artistNameFa || ""}`) || candFamily.startsWith("persian-");

  if (seedFamily === "unknown" || candFamily === "unknown") {
    const seedGenre = (seed.genre || "").toLowerCase();
    if (seedFamily === "persian-traditional" && !candPersian) return false;
    if (seedFamily === "persian-rap" && candFamily !== "hiphop" && !candPersian) return false;
    if (/rock|metal|classical|traditional/.test(seedGenre) && candFamily === "unknown") return false;
    if (seedPersian && !candPersian && candFamily !== "unknown" && candFamily !== seedFamily) return false;
    return true;
  }

  if (seedFamily === candFamily) return true;
  if (
    ((seedFamily === "persian-pop" && candFamily === "pop") || (seedFamily === "pop" && candFamily === "persian-pop")) &&
    seedPersian === candPersian
  ) {
    return true;
  }
  if (
    ((seedFamily === "persian-rap" && candFamily === "hiphop") || (seedFamily === "hiphop" && candFamily === "persian-rap")) &&
    seedPersian === candPersian
  ) {
    return true;
  }
  return false;
}

function isAcceptableRadioTrack(seed: Track, cand: Track, seedFamily: RadioStyleFamily): boolean {
  if (!cand || !cand.id) return false;
  if (cand.id === seed.id || areTracksSameIdentity(seed, cand)) return false;
  if (typeof cand.durationSec === "number" && cand.durationSec > 660) return false;
  if (typeof cand.durationSec === "number" && cand.durationSec > 0 && cand.durationSec < 35) return false;
  if (hasMismatchedVersionQualifier(seed.title || "", cand.title || "")) return false;
  if (!isGenreCompatible(seed, seedFamily, cand)) return false;
  return true;
}

/**
 * Builds an artist- and vibe-matched radio queue seeded by the given track.
 * Combines Soundify catalog discovery with direct YouTube/global search on Android
 * while filtering out 1-hour mixes, duplicates, and version mismatches.
 */
export async function buildSongRadioQueue(
  seedTrack: Track,
  existingPool: Track[] = [],
  limit = 18,
): Promise<Track[]> {
  const seed = normalizeTrack(seedTrack);
  const { title: cleanT, artist: cleanA } = extractCleanTitleAndArtist(seed.title, seed.artistName);
  const effectiveArtist =
    cleanA && !GENERIC_ARTIST_RE.test(cleanA.trim())
      ? cleanA.trim()
      : seed.artistName && !GENERIC_ARTIST_RE.test(seed.artistName.trim())
        ? seed.artistName.trim()
        : "";
  const effectiveTitle = (cleanT || seed.title || "").trim();
  const initialGenre = (seed.genre || "").trim();
  const initialUseGenre = initialGenre.length >= 2 && !GENERIC_GENRE_RE.test(initialGenre);

  const withTimeout = <T>(p: Promise<T>, ms: number, fallback: T): Promise<T> =>
    Promise.race([p, new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms))]);

  const artistBucket: Track[] = [];
  const multiArtistBucket: Track[] = [];
  const vibeBucket: Track[] = [];
  let inferredGenre = "";

  const tasks: Array<Promise<void>> = [];
  const hasNativeRadio = isYouTubeDirectAvailable() && typeof fetchTrackRadioDirect === "function";

  if (hasNativeRadio) {
    tasks.push(
      withTimeout(
        fetchTrackRadioDirect({
          title: effectiveTitle,
          artist: effectiveArtist,
          source: seed.source,
          trackId: seed.id,
          pageUrl: seed.pageUrl || seed.audioUrl || "",
          limit: Math.max(limit + 4, 20),
        }).catch(() => null),
        4200,
        null,
      ).then((radioRes) => {
        if (!radioRes) return;
        if (radioRes.inferredGenre && radioRes.inferredGenre.length >= 2) {
          inferredGenre = radioRes.inferredGenre;
        }
        for (const t of radioRes.tracks || []) {
          multiArtistBucket.push(t);
        }
      }),
    );
  }

  if (effectiveArtist.length >= 2) {
    tasks.push(
      withTimeout(
        api.getTracks({ q: effectiveArtist, limit: 8 }).catch(() => ({ tracks: [] })),
        3500,
        { tracks: [] },
      ).then((r) => {
        for (const t of r.tracks || []) artistBucket.push(t);
      }),
    );

    const styleTerm = initialUseGenre ? initialGenre : "";
    const styleQuery = `${effectiveArtist} ${styleTerm || "similar artists mix"}`.trim();
    if (isYouTubeDirectAvailable() && isExternalTrack(seed)) {
      tasks.push(
        withTimeout(searchYouTubeArtistTracks(effectiveArtist, 6).catch(() => []), 4200, []).then((list) => {
          for (const t of list || []) artistBucket.push(t);
        }),
      );
      if (!hasNativeRadio) {
        tasks.push(
          withTimeout(
            searchYouTubeDirect(styleQuery, 10).catch(() => []),
            4200,
            [],
          ).then((list) => {
            for (const t of list || []) vibeBucket.push(t);
          }),
        );
      }
    } else if (isExternalTrack(seed) || effectiveArtist.length >= 2) {
      tasks.push(
        withTimeout(
          api.searchExternal(`${effectiveArtist} ${styleTerm}`.trim(), "youtube", 10).catch(() => ({ results: [] })),
          4500,
          { results: [] },
        ).then((r) => {
          for (const t of (r as { results?: Track[] }).results || []) vibeBucket.push(t);
        }),
      );
    }
  } else if (effectiveTitle.length >= 2) {
    tasks.push(
      withTimeout(
        api.getTracks({ q: effectiveTitle, limit: 10 }).catch(() => ({ tracks: [] })),
        3500,
        { tracks: [] },
      ).then((r) => {
        for (const t of r.tracks || []) vibeBucket.push(t);
      }),
    );
  }

  if (initialUseGenre) {
    tasks.push(
      withTimeout(
        api.getTracks({ genre: initialGenre, sort: "popular", limit: 16 }).catch(() => ({ tracks: [] })),
        3500,
        { tracks: [] },
      ).then((r) => {
        for (const t of r.tracks || []) vibeBucket.push(t);
      }),
    );
  }

  if (seed.mood && seed.mood.trim().length >= 2 && !initialUseGenre) {
    tasks.push(
      withTimeout(
        api.getTracks({ mood: seed.mood.trim(), sort: "popular", limit: 10 }).catch(() => ({ tracks: [] })),
        3000,
        { tracks: [] },
      ).then((r) => {
        for (const t of r.tracks || []) vibeBucket.push(t);
      }),
    );
  }

  await Promise.allSettled(tasks);

  const effectiveGenre = initialUseGenre ? initialGenre : inferredGenre;
  const effectiveSeed = effectiveGenre && effectiveGenre !== seed.genre ? { ...seed, genre: effectiveGenre } : seed;
  const seedFamily = classifyTrackStyleFamily(effectiveSeed);

  if (!initialUseGenre && inferredGenre && !GENERIC_GENRE_RE.test(inferredGenre)) {
    const inferredCatalog = await withTimeout(
      api.getTracks({ genre: inferredGenre, sort: "popular", limit: 12 }).catch(() => ({ tracks: [] })),
      1800,
      { tracks: [] },
    );
    for (const t of inferredCatalog.tracks || []) {
      vibeBucket.push(t);
    }
  }

  // True artist-diverse round-robin interleaver:
  // 1) Group deduplicated acceptable candidates by canonical primary artist.
  // 2) Shuffle artist bucket order with light entropy so repeated Radio sessions vary.
  // 3) Pass 1 picks MAX 1 track per artist (prioritizing non-seed artists).
  // 4) Pass 2 (only if still below limit) adds a 2nd track per artist with zero consecutive same-artist tracks.
  // 5) Pass 3 (only when pool is tiny / single-artist) appends remaining deduplicated style-matched tracks.
  const dedupedValid: Track[] = [];
  const registerValid = (items: Track[] | null | undefined, requireStrictGenre = false) => {
    if (!Array.isArray(items)) return;
    for (const raw of items) {
      if (!raw) continue;
      const cand = normalizeTrack(raw);
      if (!isAcceptableRadioTrack(effectiveSeed, cand, seedFamily)) continue;
      if (requireStrictGenre) {
        const candFamily = classifyTrackStyleFamily(cand);
        const sameArtist = areRadioArtistsRelated(effectiveSeed, cand);
        if (seedFamily !== "unknown" && candFamily === "unknown" && !sameArtist) continue;
        if (seedFamily === "unknown" && !sameArtist) {
          const seedPersian = PERSIAN_SCRIPT_RE.test(`${effectiveSeed.title || ""} ${effectiveSeed.titleFa || ""}`);
          const candPersian = PERSIAN_SCRIPT_RE.test(`${cand.title || ""} ${cand.titleFa || ""}`);
          if (candFamily !== "unknown" || seedPersian !== candPersian) continue;
        }
      }
      const dupIdx = dedupedValid.findIndex((x) => x.id === cand.id || areTracksSameIdentity(x, cand));
      if (dupIdx >= 0) {
        if (isExternalTrack(dedupedValid[dupIdx]) && !isExternalTrack(cand)) {
          dedupedValid[dupIdx] = cand;
        }
        continue;
      }
      dedupedValid.push(cand);
    }
  };

  const combinedVibe: Track[] = [];
  const maxVibeLen = Math.max(multiArtistBucket.length, vibeBucket.length);
  for (let i = 0; i < maxVibeLen; i++) {
    if (i < multiArtistBucket.length) combinedVibe.push(multiArtistBucket[i]);
    if (i < vibeBucket.length) combinedVibe.push(vibeBucket[i]);
  }

  registerValid(combinedVibe.filter((t) => !areRadioArtistsRelated(effectiveSeed, t)), false);
  registerValid(combinedVibe.filter((t) => areRadioArtistsRelated(effectiveSeed, t)), false);
  registerValid(artistBucket, false);
  if (dedupedValid.length < limit && existingPool.length > 0) {
    registerValid(existingPool, true);
  }

  const buckets = new Map<string, Track[]>();
  const seedKey = cleanArtistKey(effectiveSeed);
  for (const tr of dedupedValid) {
    const key = cleanArtistKey(tr) || tr.id;
    const list = buckets.get(key) || [];
    list.push(tr);
    buckets.set(key, list);
  }

  const shuffleInPlace = <T,>(arr: T[]) => {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
  };

  const nonSeedKeys = Array.from(buckets.keys()).filter((k) => k !== seedKey);
  shuffleInPlace(nonSeedKeys);
  const orderedKeys = seedKey && buckets.has(seedKey) ? [...nonSeedKeys, seedKey] : nonSeedKeys;

  const collected: Track[] = [];
  const usedIds = new Set<string>();
  const artistPickedCount = new Map<string, number>();

  const tryPickFromBucket = (key: string, maxForArtist: number, allowConsecutive: boolean): boolean => {
    const list = buckets.get(key);
    if (!list || list.length === 0) return false;
    if (maxForArtist > 0 && (artistPickedCount.get(key) || 0) >= maxForArtist) return false;
    const lastArtist = collected.length > 0 ? cleanArtistKey(collected[collected.length - 1]) : seedKey;
    if (!allowConsecutive && key === lastArtist) return false;
    const next = list.find((t) => !usedIds.has(t.id));
    if (!next) return false;
    usedIds.add(next.id);
    artistPickedCount.set(key, (artistPickedCount.get(key) || 0) + 1);
    collected.push(next);
    return true;
  };

  // Pass 1: Max 1 track per artist, zero consecutive same-artist tracks
  for (const key of orderedKeys) {
    if (collected.length >= limit) break;
    tryPickFromBucket(key, 1, false);
  }
  // Pass 2: Max 2 tracks per artist, zero consecutive same-artist tracks
  if (collected.length < limit) {
    let progressed = true;
    while (collected.length < limit && progressed) {
      progressed = false;
      for (const key of orderedKeys) {
        if (collected.length >= limit) break;
        if (tryPickFromBucket(key, 2, false)) progressed = true;
      }
    }
  }
  // Pass 3: Fallback when pool has very few artists (keeps same-artist tracks like unit test pools)
  if (collected.length < limit) {
    let progressed = true;
    while (collected.length < limit && progressed) {
      progressed = false;
      for (const key of orderedKeys) {
        if (collected.length >= limit) break;
        if (tryPickFromBucket(key, 0, true)) progressed = true;
      }
    }
  }

  return [seed, ...collected.slice(0, Math.max(1, limit))];
}
