import { api, isExternalTrack, normalizeTrack } from "./api";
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

type RadioStyleFamily =
  | "persian-rap"
  | "persian-pop"
  | "persian-traditional"
  | "hiphop"
  | "pop"
  | "rock"
  | "electronic"
  | "rnb"
  | "acoustic"
  | "classical"
  | "unknown";

function cleanArtistKey(track: Partial<Track>): string {
  const raw = (track.artistName || "").toLowerCase().replace(/\b(?:feat\.?|ft\.?|featuring|with)\b.*$/i, "");
  return raw
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function classifyTrackStyleFamily(track: Partial<Track>): RadioStyleFamily {
  const g = (track.genre || "").toLowerCase().trim();
  const m = (track.mood || "").toLowerCase().trim();
  const meta = `${g} ${m} ${(track.album || "").toLowerCase()} ${(track.title || "").toLowerCase()}`;
  const isPersian =
    PERSIAN_SCRIPT_RE.test(`${track.title || ""} ${track.titleFa || ""} ${track.artistName || ""} ${track.artistNameFa || ""}`) ||
    /persian|iran|farsi|فارسی|ایرانی/.test(meta);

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
  if (/(?:persian pop|pop|dance|پاپ)/i.test(g)) {
    return isPersian ? "persian-pop" : "pop";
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
  if (seedFamily === "unknown" || candFamily === "unknown") {
    // When genre is unknown on an external stream, prevent mixing Western English rock/hiphop with Persian tracks
    const seedPersian = PERSIAN_SCRIPT_RE.test(`${seed.title || ""} ${seed.titleFa || ""} ${seed.artistNameFa || ""}`);
    const candPersian = PERSIAN_SCRIPT_RE.test(`${cand.title || ""} ${cand.titleFa || ""} ${cand.artistNameFa || ""}`);
    const seedGenre = (seed.genre || "").toLowerCase();
    if (seedFamily === "persian-traditional" && !candPersian) return false;
    if (seedFamily === "persian-rap" && candFamily !== "hiphop" && !candPersian) return false;
    if (/rock|metal|classical|traditional/.test(seedGenre) && candFamily === "unknown") return false;
    if (seedPersian && !candPersian && candFamily !== "unknown" && candFamily !== seedFamily) return false;
    return true;
  }

  if (seedFamily === candFamily) return true;
  if ((seedFamily === "persian-pop" && candFamily === "pop") || (seedFamily === "pop" && candFamily === "persian-pop")) {
    return true;
  }
  if ((seedFamily === "persian-rap" && candFamily === "hiphop") || (seedFamily === "hiphop" && candFamily === "persian-rap")) {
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

  const collected: Track[] = [];
  const deferredArtistOverflow: Track[] = [];
  const artistCounts = new Map<string, number>();

  const pushUnique = (
    items: Track[] | null | undefined,
    requireStrictGenre = false,
    maxPerArtist = 2,
  ) => {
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
      const dupIdx = collected.findIndex((x) => x.id === cand.id || areTracksSameIdentity(x, cand));
      if (dupIdx >= 0) {
        if (isExternalTrack(collected[dupIdx]) && !isExternalTrack(cand)) {
          collected[dupIdx] = cand;
        }
        continue;
      }
      const aKey = cleanArtistKey(cand);
      if (maxPerArtist > 0 && aKey) {
        const count = artistCounts.get(aKey) || 0;
        if (count >= maxPerArtist) {
          if (!deferredArtistOverflow.some((x) => x.id === cand.id || areTracksSameIdentity(x, cand))) {
            deferredArtistOverflow.push(cand);
          }
          continue;
        }
        artistCounts.set(aKey, count + 1);
      }
      collected.push(cand);
    }
  };

  // Prioritize genuine multi-artist radio discovery ahead of same-artist catalog fill,
  // capping any single artist (including the seed artist) to 2 tracks in primary pass.
  const combinedVibe: Track[] = [];
  const maxVibeLen = Math.max(multiArtistBucket.length, vibeBucket.length);
  for (let i = 0; i < maxVibeLen; i++) {
    if (i < multiArtistBucket.length) combinedVibe.push(multiArtistBucket[i]);
    if (i < vibeBucket.length) combinedVibe.push(vibeBucket[i]);
  }
  const combinedVibeDifferentArtist = combinedVibe.filter((t) => !areRadioArtistsRelated(effectiveSeed, t));
  const combinedVibeSameArtist = combinedVibe.filter((t) => areRadioArtistsRelated(effectiveSeed, t));

  pushUnique(combinedVibeDifferentArtist, false, 2);
  pushUnique(combinedVibeSameArtist, false, 2);
  pushUnique(artistBucket, false, 2);

  // Relax per-artist cap only if diverse tracks were insufficient to fill requested queue length
  if (collected.length < limit && deferredArtistOverflow.length > 0) {
    pushUnique(deferredArtistOverflow, false, 0);
  }

  // Only top up from existing queue pool with tracks that strictly match the seed's style/artist
  if (collected.length < limit && existingPool.length > 0) {
    pushUnique(existingPool, true, 2);
    if (collected.length < limit) {
      pushUnique(existingPool, true, 0);
    }
  }

  return [seed, ...collected.slice(0, Math.max(1, limit))];
}
