import { api, isExternalTrack, normalizeTrack } from "./api";
import {
  canonicalizeArtistString,
  inferArtistStyleFamily,
  splitTrackArtists,
  toPhoneticSkeleton,
  type ArtistStyleFamily,
} from "./artistResolver";
import { getDiscoveryMix } from "./discoveryMixes";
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
const TURKISH_SCRIPT_RE = /[ğĞşŞıİ]/;
const TURKISH_HINT_RE = /\b(?:türkçe|turkish|şarkı|aşk|gözler|hayat)\b/i;

const PERSIAN_NOSTALGIA_KEYS = new Set([
  "ebi", "dariush", "moein", "hayedeh", "mahasti", "googoosh",
  "siavash_ghomayshi", "shadmehr", "omid", "viguen", "farhad_mehrad",
  "fereydoun_foroughi", "martik", "shohreh", "leila_forouhar", "homeyra",
]);
const CLASSIC_FOREIGN_POP_KEYS = new Set([
  "michael_jackson", "prince", "madonna", "whitney_houston", "george_michael",
  "phil_collins", "elton_john", "modern_talking", "stevie_wonder", "lionel_richie",
]);
const CLASSIC_ROCK_KEYS = new Set([
  "eagles", "queen", "pink_floyd", "fleetwood_mac", "the_beatles",
  "led_zeppelin", "scorpions", "bon_jovi", "nirvana", "metallica",
]);

const PERSIAN_POP_PEERS = [
  "Behnam Bani", "Mohsen Yeganeh", "Alireza Talischi", "Majid Razavi",
  "Haamim", "Reza Bahram", "Garsha Rezaei", "Aron Afshar",
  "Mohsen Ebrahimzadeh", "Macan Band",
];
const PERSIAN_RAP_PEERS = [
  "Shayea", "Yas", "Ho3ein", "Reza Pishro",
  "Ali Sorena", "Mehrad Hidden", "Behzad Leito", "Dorcci",
];

const TITLE_CONSONANTS: Record<string, string> = {
  ب: "b", پ: "p", ت: "t", ط: "t", ث: "s", س: "s", ص: "s",
  ج: "j", چ: "ch", ح: "h", ه: "h", خ: "kh", د: "d",
  ذ: "z", ز: "z", ر: "r", ژ: "zh", ش: "sh", ظ: "z", ض: "z",
  ع: "a", غ: "gh", ق: "gh", ف: "f", ک: "k", گ: "g",
  ل: "l", م: "m", ن: "n", و: "v", ی: "y", ا: "a",
};

const EDITION_NOISE_RE =
  /\s*(?:\([^)]*(?:remaster(?:ed)?|radio\s*edit|single\s*version|album\s*version|deluxe|bonus\s*track|official\s*(?:audio|video|music\s*video)|lyric\s*video|audio|hd|4k|explicit|clean|mono|stereo|anniversary\s*edition|original\s*mix)[^)]*\)|\[[^\]]*(?:remaster(?:ed)?|radio\s*edit|single\s*version|album\s*version|deluxe|bonus\s*track|official\s*(?:audio|video|music\s*video)|lyric\s*video|audio|hd|4k|explicit|clean|mono|stereo|anniversary\s*edition|original\s*mix)[^\]]*\]|(?:[-–—|]\s*)(?:\d{4}\s*)?(?:remaster(?:ed)?|radio\s*edit|single\s*version|album\s*version|deluxe|bonus\s*track|official\s*(?:audio|video|music\s*video)|lyric\s*video|anniversary\s*edition|original\s*mix)\b.*$)/gi;

type RadioStyleFamily = ArtistStyleFamily;

function extractArtistKeys(track: Partial<Track>): Set<string> {
  const keys = new Set<string>();
  const addTokens = (rawArtist: string, rawTitle: string) => {
    const tokens = splitTrackArtists(rawArtist, rawTitle);
    for (const tok of tokens) {
      const trimmed = tok.trim();
      if (!trimmed || GENERIC_ARTIST_RE.test(trimmed)) continue;
      const skel = toPhoneticSkeleton(trimmed);
      if (skel && skel.length >= 2) {
        keys.add(skel);
      } else {
        const canon = canonicalizeArtistString(trimmed);
        if (canon.length >= 2 && !GENERIC_ARTIST_RE.test(canon)) keys.add(canon);
      }
    }
  };
  addTokens(track.artistName || "", track.title || "");
  addTokens(track.artistNameFa || "", track.titleFa || "");
  return keys;
}

function cleanArtistKey(track: Partial<Track>): string {
  const splitEn = splitTrackArtists(track.artistName || "", track.title || "");
  const splitFa = splitTrackArtists(track.artistNameFa || "", track.titleFa || "");
  const primary = splitEn[0] || splitFa[0] || "";
  if (primary && !GENERIC_ARTIST_RE.test(primary.trim())) {
    const skel = toPhoneticSkeleton(primary);
    if (skel && skel.length >= 2) return skel;
    return canonicalizeArtistString(primary);
  }
  const raw = (track.artistName || "").toLowerCase().replace(/\b(?:feat\.?|ft\.?|featuring|with)\b.*$/i, "");
  return toPhoneticSkeleton(raw) || raw.replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
}

function normalizeTitleForRadioDedup(raw: string, artistKeys?: Set<string>): string {
  if (!raw) return "";
  let s = raw.replace(EDITION_NOISE_RE, " ");
  // Strip leading "Artist - " prefix when it repeats one of this track's artists
  const dashIdx = s.search(/\s[-–—]\s/);
  if (dashIdx > 0 && artistKeys && artistKeys.size > 0) {
    const prefix = s.slice(0, dashIdx).trim();
    const prefixSkel = toPhoneticSkeleton(prefix);
    if (prefixSkel && artistKeys.has(prefixSkel)) {
      s = s.slice(dashIdx).replace(/^\s*[-–—]\s*/, "");
    }
  }
  return canonicalizeArtistString(s)
    .replace(/\b(?:\d{4}\s*)?(?:remaster(?:ed)?|radio\s*edit|single\s*version|album\s*version|deluxe|bonus\s*track|anniversary\s*edition|original\s*mix)\b/gi, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function foldTitlePhonetic(raw: string, artistKeys?: Set<string>): string {
  const norm = normalizeTitleForRadioDedup(raw, artistKeys);
  if (!norm) return "";
  let out = "";
  for (const ch of norm) {
    if (ch >= "0" && ch <= "9") out += ch;
    else if (ch >= "a" && ch <= "z") out += ch;
    else if (TITLE_CONSONANTS[ch]) out += TITLE_CONSONANTS[ch];
  }
  return out
    .replace(/([a-z0-9])\1+/g, "$1")
    .replace(/ph/g, "f")
    .replace(/qu|ck/g, "k")
    .replace(/w/g, "v")
    .replace(/y/g, "i")
    .replace(/[aeiou]/g, "");
}

function isSameRadioSong(a: Track, b: Track): boolean {
  if (a.id === b.id || areTracksSameIdentity(a, b)) return true;
  if (!areRadioArtistsRelated(a, b)) return false;

  const aKeys = extractArtistKeys(a);
  const bKeys = extractArtistKeys(b);
  const titlesA = [a.title || "", a.titleFa || ""].filter(Boolean);
  const titlesB = [b.title || "", b.titleFa || ""].filter(Boolean);

  for (const ta of titlesA) {
    const normA = normalizeTitleForRadioDedup(ta, aKeys);
    const phonA = foldTitlePhonetic(ta, aKeys);
    for (const tb of titlesB) {
      const normB = normalizeTitleForRadioDedup(tb, bKeys);
      if (normA && normB && normA === normB) return true;
      const phonB = foldTitlePhonetic(tb, bKeys);
      if (phonA.length >= 4 && phonB.length >= 4 && phonA === phonB) return true;
    }
  }
  return false;
}

export function classifyTrackStyleFamily(track: Partial<Track>): RadioStyleFamily {
  const g = (track.genre || "").toLowerCase().trim();
  const m = (track.mood || "").toLowerCase().trim();
  const meta = `${g} ${m} ${(track.album || "").toLowerCase()} ${(track.title || "").toLowerCase()}`;
  const isPersian =
    PERSIAN_SCRIPT_RE.test(`${track.title || ""} ${track.titleFa || ""} ${track.artistName || ""} ${track.artistNameFa || ""}`) ||
    /persian|iran|farsi|فارسی|ایرانی/.test(meta);

  // Known artist taxonomy takes priority over noisy Deezer/YouTube genre tags
  // unless the track carries an explicit non-overlapping hard genre tag (e.g. Heavy Metal live cover).
  const inferred = inferArtistStyleFamily(track.artistName || "", track.title);
  if (inferred !== "unknown") {
    if (!GENERIC_GENRE_RE.test(g)) {
      if (/(?:heavy\s*metal|metal|punk|grunge|alternative|indie rock|راک|متال)/i.test(g) && inferred !== "rock") {
        return "rock";
      }
      if (/(?:traditional|sonati|classical|dastgah|سنتی|کلاسیک|دستگاه|موسیقی اصیل)/i.test(g) && inferred !== "persian-traditional" && inferred !== "classical") {
        return isPersian ? "persian-traditional" : "classical";
      }
      if (/(?:edm|electronic|house|techno|trance|dubstep|synth|الکترونیک|هاوس|تکنو)/i.test(g) && inferred !== "electronic") {
        return "electronic";
      }
      if (/(?:jazz|blues|جز)/i.test(g) && inferred !== "rnb") {
        return "rnb";
      }
    }
    return inferred;
  }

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

  if (/(?:persian rap|رپ فارسی)/i.test(meta)) {
    return "persian-rap";
  }
  if (isPersian && /(?:pop|sad|romantic|love|عاشقانه|شاد|غمگین)/i.test(meta)) {
    return "persian-pop";
  }
  return "unknown";
}

function areRadioArtistsRelated(seed: Track, cand: Track): boolean {
  const seedKeys = extractArtistKeys(seed);
  if (seedKeys.size === 0) return false;
  const candKeys = extractArtistKeys(cand);
  for (const k of seedKeys) {
    if (candKeys.has(k)) return true;
  }
  return false;
}

function isTurkishTrack(track: Partial<Track>, family: RadioStyleFamily): boolean {
  if (family === "turkish-pop") return true;
  const text = `${track.title || ""} ${track.titleFa || ""} ${track.artistName || ""} ${track.artistNameFa || ""}`;
  return TURKISH_SCRIPT_RE.test(text) || TURKISH_HINT_RE.test(text);
}

function isGenreCompatible(seed: Track, seedFamily: RadioStyleFamily, cand: Track): boolean {
  const sameArtist = areRadioArtistsRelated(seed, cand);
  const candFamily = classifyTrackStyleFamily(cand);
  if (sameArtist) {
    if (candFamily === "unknown" || candFamily === seedFamily || seedFamily === "unknown") return true;
    if (
      (seedFamily === "persian-pop" && candFamily === "pop") ||
      (seedFamily === "pop" && candFamily === "persian-pop") ||
      (seedFamily === "persian-rap" && candFamily === "hiphop") ||
      (seedFamily === "hiphop" && candFamily === "persian-rap")
    ) {
      return true;
    }
    return false;
  }
  const seedPersian = PERSIAN_SCRIPT_RE.test(`${seed.title || ""} ${seed.titleFa || ""} ${seed.artistNameFa || ""}`) || seedFamily.startsWith("persian-");
  const candPersian = PERSIAN_SCRIPT_RE.test(`${cand.title || ""} ${cand.titleFa || ""} ${cand.artistNameFa || ""}`) || candFamily.startsWith("persian-");
  const seedTurkish = isTurkishTrack(seed, seedFamily);
  const candTurkish = isTurkishTrack(cand, candFamily);

  // Strict cross-language isolation for foreign seeds (prevents Persian / Turkish leakage into Michael Jackson, Eagles, etc.)
  if (!seedPersian && candPersian) return false;
  if (!seedTurkish && candTurkish) return false;

  const seedKey = cleanArtistKey(seed);
  const candKey = cleanArtistKey(cand);

  // Classic foreign pop crossover (80s/classic legends)
  if (CLASSIC_FOREIGN_POP_KEYS.has(seedKey)) {
    if (candFamily === "hiphop" || candFamily === "turkish-pop" || candFamily.startsWith("persian-")) return false;
    if (candFamily === "pop" || candFamily === "rnb" || candFamily === "rock" || candFamily === "electronic") return true;
  }

  // Classic rock isolation
  if (CLASSIC_ROCK_KEYS.has(seedKey)) {
    if (candFamily === "hiphop" || candFamily === "turkish-pop" || candFamily.startsWith("persian-")) return false;
    if (candFamily === "rock") return true;
    if (candFamily === "pop" && (CLASSIC_FOREIGN_POP_KEYS.has(candKey) || CLASSIC_ROCK_KEYS.has(candKey))) return true;
    if (candFamily !== "unknown") return false;
  }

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
  if (isSameRadioSong(seed, cand)) return false;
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
  const holiday = /\b(?:christmas|xmas|yuletide|navidad|noël|کریسمس)\b/i.test(effectiveTitle);
  const holidaySong = /christmas|xmas|navidad|noël|yuletide|کریسمس|winter wonderland|santa|snowman|sleigh|jingle|mistletoe|let it snow|silent night|holiday|deck the halls|last december|snowfall|frosty|rudolph|o holy night/i;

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
      if (holiday && !holidaySong.test([cand.title, cand.titleFa, cand.album].join(" "))) continue;
      if (requireStrictGenre && !holiday && seedFamily === "unknown" &&
          !areRadioArtistsRelated(effectiveSeed, cand) && multiArtistBucket.length > 0) continue;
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
      const dupIdx = dedupedValid.findIndex((x) => isSameRadioSong(x, cand));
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

  // Only the seed-specific radio feed can vouch for untagged recommendations,
  // and even it must stay strict for Persian Rap / Traditional where Deezer mixes pop & dance.
  const fromStation = new Set(multiArtistBucket.map(track => track.id));
  const strictStation = seedFamily === "persian-rap" || seedFamily === "persian-traditional";
  registerValid(combinedVibe.filter(t => !areRadioArtistsRelated(effectiveSeed, t) && fromStation.has(t.id)), strictStation);
  registerValid(combinedVibe.filter(t => !areRadioArtistsRelated(effectiveSeed, t) && !fromStation.has(t.id)), true);
  registerValid(combinedVibe.filter((t) => areRadioArtistsRelated(effectiveSeed, t)), false);
  registerValid(artistBucket, true);
  if (dedupedValid.length < limit && existingPool.length > 0 &&
      (holiday || seedFamily !== "unknown" || !multiArtistBucket.length)) {
    registerValid(existingPool, true);
  }

  const seedKey = cleanArtistKey(effectiveSeed);
  const countDistinctNonSeed = (): number => {
    const distinct = new Set<string>();
    for (const tr of dedupedValid) {
      const k = cleanArtistKey(tr);
      if (k && k !== seedKey) distinct.add(k);
    }
    return distinct.size;
  };

  const shuffleInPlace = <T,>(arr: T[]) => {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
  };

  // Sparse-station multi-artist backfill (guards native Deezer calls so Vitest/Node never hits live HTTP)
  if (!holiday && countDistinctNonSeed() < 4 && dedupedValid.length < limit) {
    const isCapacitorNative =
      typeof window !== "undefined" && Boolean((window as Window & { Capacitor?: unknown }).Capacitor);

    if (isCapacitorNative) {
      let mixId: string | null = null;
      if (PERSIAN_NOSTALGIA_KEYS.has(seedKey)) mixId = "classic-fa";
      else if (CLASSIC_FOREIGN_POP_KEYS.has(seedKey)) mixId = "eighties";
      else if (CLASSIC_ROCK_KEYS.has(seedKey) || seedFamily === "rock") mixId = "rock";

      if (mixId) {
        const mixRes = await withTimeout(getDiscoveryMix(mixId).catch(() => null), 2600, null);
        if (mixRes?.tracks?.length) {
          registerValid(mixRes.tracks, false);
        }
      }
    }

    if (seedFamily === "persian-pop" && !PERSIAN_NOSTALGIA_KEYS.has(seedKey) && countDistinctNonSeed() < 4) {
      if (!(initialUseGenre && initialGenre.toLowerCase() === "persian pop")) {
        const popCat = await withTimeout(
          api.getTracks({ genre: "Persian Pop", sort: "popular", limit: 20 }).catch(() => ({ tracks: [] })),
          2000,
          { tracks: [] },
        );
        registerValid(popCat.tracks, true);
      }
      if (countDistinctNonSeed() < 4 && isYouTubeDirectAvailable()) {
        const peers = PERSIAN_POP_PEERS.filter((p) => toPhoneticSkeleton(p) !== seedKey);
        shuffleInPlace(peers);
        const picked = peers.slice(0, 3);
        const peerResults = await Promise.all(
          picked.map((peer) => withTimeout(searchYouTubeArtistTracks(peer, 3).catch(() => []), 2600, [])),
        );
        for (const list of peerResults) {
          registerValid(list, false);
        }
      }
    } else if (seedFamily === "persian-rap" && countDistinctNonSeed() < 4 && isYouTubeDirectAvailable()) {
      const peers = PERSIAN_RAP_PEERS.filter((p) => toPhoneticSkeleton(p) !== seedKey);
      shuffleInPlace(peers);
      const picked = peers.slice(0, 3);
      const peerResults = await Promise.all(
        picked.map((peer) => withTimeout(searchYouTubeArtistTracks(peer, 3).catch(() => []), 2600, [])),
      );
      for (const list of peerResults) {
        registerValid(list, false);
      }
    }
  }

  const buckets = new Map<string, Track[]>();
  for (const tr of dedupedValid) {
    const key = cleanArtistKey(tr) || tr.id;
    const list = buckets.get(key) || [];
    list.push(tr);
    buckets.set(key, list);
  }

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
  if (buckets.size === 1) {
    while (collected.length < limit && tryPickFromBucket(orderedKeys[0], 2, true)) {
      // A sparse station should end rather than turn into an artist discography.
    }
  }

  return [seed, ...collected.slice(0, Math.max(1, limit))];
}
