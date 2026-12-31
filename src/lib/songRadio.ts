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
  "led_zeppelin", "scorpions", "bon_jovi",
]);

export const DEFAULT_RADIO_QUEUE_SIZE = 40;

const PERSIAN_POP_PEERS = [
  "Behnam Bani", "Mohsen Yeganeh", "Alireza Talischi", "Majid Razavi",
  "Haamim", "Reza Bahram", "Garsha Rezaei", "Aron Afshar",
  "Mohsen Ebrahimzadeh", "Macan Band", "Sina Shabankhani", "Masih",
  "Hoorosh Band", "Babak Jahanbakhsh", "Sirvan Khosravi", "Xaniar Khosravi",
  "Saman Jalili", "Morteza Pashaei", "Ali Yasini", "Ehsan Khajeh Amiri",
];
const PERSIAN_RAP_PEERS = [
  "Shayea", "Yas", "Ho3ein", "Reza Pishro",
  "Ali Sorena", "Mehrad Hidden", "Behzad Leito", "Dorcci",
  "Putak", "Hiphopologist", "Sijal", "Sohrab MJ",
  "Koorosh", "Arta", "Vinak", "Chvrsi",
  "Poori", "Shayan Yo", "Erfan", "Khalse",
  "Hichkas", "Fadaei", "Bahram", "HesamTiem",
  "Kagan", "021kid", "021g", "Gdaal",
  "Sadegh", "Sina Sae", "Young Sudden", "Isam",
  "Bamdad", "MahyaR", "Sajad Shahi", "Alireza JJ",
  "The Wantons", "Zedbazi",
];
const PERSIAN_NOSTALGIA_PEERS = [
  "Ebi", "Dariush", "Moein", "Hayedeh", "Mahasti", "Googoosh",
  "Siavash Ghomayshi", "Shadmehr Aghili", "Omid", "Viguen",
  "Farhad Mehrad", "Martik", "Shohreh", "Leila Forouhar", "Homeyra",
];
const FOREIGN_POP_PEERS = [
  "The Weeknd", "Dua Lipa", "Bruno Mars", "Taylor Swift", "Billie Eilish",
  "Ariana Grande", "Justin Bieber", "Harry Styles", "Ed Sheeran", "Shawn Mendes",
  "Sia", "Adele", "Rihanna", "Katy Perry", "Lady Gaga",
];
const FOREIGN_HIPHOP_PEERS = [
  "Drake", "Travis Scott", "Kendrick Lamar", "21 Savage", "Future",
  "Metro Boomin", "J. Cole", "Post Malone", "Central Cee", "Eminem",
  "Kanye West", "Gunna", "Lil Baby", "Don Toliver",
];
const FOREIGN_RNB_PEERS = [
  "Frank Ocean", "SZA", "Daniel Caesar", "Brent Faiyaz", "Giveon",
  "Bryson Tiller", "Khalid", "H.E.R.", "Summer Walker", "Steve Lacy",
];
const FOREIGN_ELECTRONIC_PEERS = [
  "Calvin Harris", "David Guetta", "Avicii", "Kygo", "Martin Garrix",
  "Zedd", "Marshmello", "Tiesto", "Alan Walker", "Disclosure",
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
  let s = raw.replace(EDITION_NOISE_RE, " ")
    .replace(/[([]\s*(?:feat(?:uring)?|ft)\.?\s+[^)\]]+[)\]]/gi, " ")
    .replace(/\s+(?:feat(?:uring)?|ft)\.?\s+.+$/i, " ")
    .replace(/['’]/g, "");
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
    .replace(/\b(?:pt|part)\.?\s*(?=\d)/gi, "part ")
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

function rockStyle(track: Track): string {
  const genre = track.genre || "";
  const key = cleanArtistKey(track);
  if (/metal|متال/i.test(genre) || key === "metallica") return "metal";
  if (/alternative|grunge|nu[- ]?rock|indie rock/i.test(genre) ||
      ["nirvana", "linkin_park", "coldplay"].includes(key)) return "alternative";
  if (/classic rock|soft rock/i.test(genre) || CLASSIC_ROCK_KEYS.has(key)) return "classic";
  return "rock";
}

function isGenreCompatible(
  seed: Track,
  seedFamily: RadioStyleFamily,
  cand: Track,
  fromNativeRadioGraph = false,
): boolean {
  const family = classifyTrackStyleFamily(cand);
  if (seedFamily === "unknown") {
    if (fromNativeRadioGraph) {
      if (family !== "unknown") {
        return isTurkishTrack(seed, seedFamily) === isTurkishTrack(cand, family);
      }
      return true;
    }
    const genre = seed.genre?.trim().toLowerCase();
    return areRadioArtistsRelated(seed, cand) || Boolean(genre && !GENERIC_GENRE_RE.test(genre) &&
      genre === cand.genre?.trim().toLowerCase());
  }
  if (family === "unknown") {
    if (fromNativeRadioGraph && isTurkishTrack(seed, seedFamily) === isTurkishTrack(cand, family)) {
      return true;
    }
    const genre = seed.genre?.trim().toLowerCase();
    return areRadioArtistsRelated(seed, cand) || Boolean(genre && !GENERIC_GENRE_RE.test(genre) &&
      genre === cand.genre?.trim().toLowerCase());
  }
  if (family !== seedFamily) return false;
  if (family === "rock" && rockStyle(seed) !== rockStyle(cand)) return false;
  return isTurkishTrack(seed, seedFamily) === isTurkishTrack(cand, family);
}

const RADIO_WINDOW_MS = 7 * 86400000;
type RadioEntry = { at: number; keys: string[] };

function historyKeys(track: Track): string[] {
  const artist = cleanArtistKey(track);
  const keys = ["id:" + track.id];
  if (artist) {
    const artists = extractArtistKeys(track);
    for (const raw of [track.title, track.titleFa]) {
      if (!raw) continue;
      const title = normalizeTitleForRadioDedup(raw, artists);
      if (title) {
        keys.push(artist + ":" + title);
        if (/\bpart \d/.test(title)) keys.push(artist + ":" + title.replace(/\bpart (?=\d)/g, "pt "));
      }
    }
  }
  return [...new Set(keys)];
}

function recentRadio(account: string): RadioEntry[] {
  try {
    const rows: RadioEntry[] = JSON.parse(localStorage.getItem("sf.radio.v1:" + account) || "[]");
    const now = Date.now();
    return rows.filter(row => row && Array.isArray(row.keys) && row.at <= now && now - row.at < RADIO_WINDOW_MS);
  } catch { return []; }
}

// Commit only after the player accepts the station. Its requested seed is always allowed.
export function rememberRadioQueue(queue: Track[], account = "guest") {
  if (queue.length < 2) return;
  const at = Date.now();
  const rows = queue.map(track => ({ at, keys: historyKeys(track) }));
  try {
    localStorage.setItem("sf.radio.v1:" + account, JSON.stringify([...recentRadio(account), ...rows].slice(-2500)));
  } catch { /* Storage may be unavailable. Playback can continue. */ }
}

function isAcceptableRadioTrack(
  seed: Track,
  cand: Track,
  seedFamily: RadioStyleFamily,
  fromNativeRadioGraph = false,
): boolean {
  if (!cand || !cand.id) return false;
  if (isSameRadioSong(seed, cand)) return false;
  if (typeof cand.durationSec === "number" && cand.durationSec > 660) return false;
  if (typeof cand.durationSec === "number" && cand.durationSec > 0 && cand.durationSec < 35) return false;
  if (hasMismatchedVersionQualifier(seed.title || "", cand.title || "")) return false;
  if (!isGenreCompatible(seed, seedFamily, cand, fromNativeRadioGraph)) return false;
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
  limit = DEFAULT_RADIO_QUEUE_SIZE,
  account = "guest",
  excludeTracks: Track[] = [],
  options?: { forceRebuild?: boolean },
): Promise<Track[]> {
  const seed = normalizeTrack(seedTrack);
  const recent = new Set(recentRadio(account).flatMap(row => row.keys));
  const excludeIds = new Set<string>();
  const validExcludes: Track[] = [];
  for (const ex of excludeTracks) {
    if (!ex || !ex.id) continue;
    excludeIds.add(ex.id);
    validExcludes.push(ex);
  }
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
          limit: Math.max(limit * 2, 70),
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
        api.getTracks({ q: effectiveArtist, limit: 14 }).catch(() => ({ tracks: [] })),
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
        withTimeout(searchYouTubeArtistTracks(effectiveArtist, 10).catch(() => []), 4200, []).then((list) => {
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
        api.getTracks({ genre: initialGenre, sort: "popular", limit: Math.max(limit * 2, 80) }).catch(() => ({ tracks: [] })),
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
  let seedFamily = classifyTrackStyleFamily(effectiveSeed);
  if (seedFamily === "unknown" && multiArtistBucket.length > 0) {
    const votes = new Map<RadioStyleFamily, number>();
    let totalClassified = 0;
    for (const neighborRaw of multiArtistBucket) {
      if (!neighborRaw) continue;
      const neighbor = normalizeTrack(neighborRaw);
      if (areRadioArtistsRelated(effectiveSeed, neighbor)) continue;
      const fam = classifyTrackStyleFamily(neighbor);
      if (fam !== "unknown") {
        votes.set(fam, (votes.get(fam) || 0) + 1);
        totalClassified++;
      }
    }
    let bestFam: RadioStyleFamily = "unknown";
    let bestCount = 0;
    for (const [fam, cnt] of votes.entries()) {
      if (cnt > bestCount) {
        bestFam = fam;
        bestCount = cnt;
      }
    }
    if (bestFam !== "unknown" && (bestCount >= 2 || (totalClassified <= 3 && bestCount >= 1))) {
      seedFamily = bestFam;
    }
  }
  const holiday = /\b(?:christmas|xmas|yuletide|navidad|noël|کریسمس)\b/i.test(effectiveTitle);
  const holidaySong = /christmas|xmas|navidad|noël|yuletide|کریسمس|winter wonderland|santa|snowman|sleigh|jingle|mistletoe|let it snow|silent night|holiday|deck the halls|last december|snowfall|frosty|rudolph|o holy night/i;

  if (!initialUseGenre && inferredGenre && !GENERIC_GENRE_RE.test(inferredGenre)) {
    const inferredCatalog = await withTimeout(
      api.getTracks({ genre: inferredGenre, sort: "popular", limit: 48 }).catch(() => ({ tracks: [] })),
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
  const registerValid = (
    items: Track[] | null | undefined,
    fromNativeRadioGraph = false,
    ignoreRecent = false,
  ) => {
    if (!Array.isArray(items)) return;
    for (const raw of items) {
      if (!raw) continue;
      const cand = normalizeTrack(raw);
      if (!ignoreRecent && recent.size && historyKeys(cand).some(key => recent.has(key))) continue;
      if (excludeIds.has(cand.id) || validExcludes.some((ex) => isSameRadioSong(ex, cand))) continue;
      if (holiday && !holidaySong.test([cand.title, cand.titleFa, cand.album].join(" "))) continue;
      if (!isAcceptableRadioTrack(effectiveSeed, cand, seedFamily, fromNativeRadioGraph)) continue;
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

  registerValid(multiArtistBucket, true);
  registerValid(vibeBucket, false);
  registerValid(artistBucket, false);
  if (dedupedValid.length < limit) registerValid(existingPool, false);

  const seedKey = cleanArtistKey(effectiveSeed);

  const shuffleInPlace = <T,>(arr: T[]) => {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
  };

  // Multi-artist backfill whenever the station hasn't filled its target length (guards native calls for tests)
  if (!holiday && dedupedValid.length < limit) {
    const isCapacitorNative =
      typeof window !== "undefined" && Boolean((window as Window & { Capacitor?: unknown }).Capacitor);

    if (isCapacitorNative) {
      let mixId: string | null = null;
      if (PERSIAN_NOSTALGIA_KEYS.has(seedKey)) mixId = "classic-fa";
      else if (CLASSIC_FOREIGN_POP_KEYS.has(seedKey)) mixId = "eighties";
      else if (CLASSIC_ROCK_KEYS.has(seedKey) || seedFamily === "rock") mixId = "rock";
      else if (seedFamily === "pop") mixId = Math.random() < 0.5 ? "tens" : "trending";
      else if (seedFamily === "rnb" || seedFamily === "hiphop" || seedFamily === "electronic") mixId = "trending";

      if (mixId) {
        const mixRes = await withTimeout(getDiscoveryMix(mixId).catch(() => null), 2600, null);
        if (mixRes?.tracks?.length) {
          registerValid(mixRes.tracks, false);
        }
      }
    }

    if (seedFamily === "persian-pop" && !PERSIAN_NOSTALGIA_KEYS.has(seedKey) && dedupedValid.length < limit) {
      if (!(initialUseGenre && initialGenre.toLowerCase() === "persian pop")) {
        const popCat = await withTimeout(
          api.getTracks({ genre: "Persian Pop", sort: "popular", limit: 36 }).catch(() => ({ tracks: [] })),
          2000,
          { tracks: [] },
        );
        registerValid(popCat.tracks, false);
      }
    }
    const peerPool = seedFamily === "persian-rap" ? PERSIAN_RAP_PEERS
      : PERSIAN_NOSTALGIA_KEYS.has(seedKey) ? PERSIAN_NOSTALGIA_PEERS
      : seedFamily === "persian-pop" ? PERSIAN_POP_PEERS
      : seedFamily === "rock" && rockStyle(effectiveSeed) === "classic"
        ? ["Queen", "Pink Floyd", "Eagles", "Fleetwood Mac", "The Beatles", "Led Zeppelin", "Scorpions", "Bon Jovi"]
      : seedFamily === "pop" ? FOREIGN_POP_PEERS
      : seedFamily === "hiphop" ? FOREIGN_HIPHOP_PEERS
      : seedFamily === "rnb" ? FOREIGN_RNB_PEERS
      : seedFamily === "electronic" ? FOREIGN_ELECTRONIC_PEERS
      : [];
    if (peerPool.length && dedupedValid.length < limit && isYouTubeDirectAvailable()) {
      const peers = peerPool.filter(p => toPhoneticSkeleton(p) !== seedKey);
      shuffleInPlace(peers);
      const pickedWave1 = peers.slice(0, 8);
      const wave1Results = await Promise.all(
        pickedWave1.map((peer) => withTimeout(searchYouTubeArtistTracks(peer, 14).catch(() => []), 3200, [])),
      );
      for (const list of wave1Results) {
        registerValid(list, false);
      }
      if (dedupedValid.length < limit && peers.length > 8) {
        const pickedWave2 = peers.slice(8, 14);
        const wave2Results = await Promise.all(
          pickedWave2.map((peer) => withTimeout(searchYouTubeArtistTracks(peer, 12).catch(() => []), 2800, [])),
        );
        for (const list of wave2Results) {
          registerValid(list, false);
        }
      }
    } else if (peerPool.length === 0 && dedupedValid.length < limit && isYouTubeDirectAvailable()) {
      const hopArtists: string[] = [];
      const seenHopKeys = new Set<string>(seedKey ? [seedKey] : []);
      for (const raw of [...multiArtistBucket, ...artistBucket]) {
        if (!raw) continue;
        for (const name of splitTrackArtists(raw.artistName || "", raw.title || "")) {
          const trimmed = name.trim();
          if (trimmed.length < 2 || GENERIC_ARTIST_RE.test(trimmed)) continue;
          const sk = toPhoneticSkeleton(trimmed) || canonicalizeArtistString(trimmed);
          if (!sk || seenHopKeys.has(sk)) continue;
          seenHopKeys.add(sk);
          hopArtists.push(trimmed);
          if (hopArtists.length >= 6) break;
        }
        if (hopArtists.length >= 6) break;
      }
      if (hopArtists.length > 0) {
        const hopResults = await Promise.all(
          hopArtists.map((peer) => withTimeout(searchYouTubeArtistTracks(peer, 10).catch(() => []), 3000, [])),
        );
        for (const list of hopResults) {
          registerValid(list, true);
        }
      }
    }
  }

  if (options?.forceRebuild && dedupedValid.length < Math.min(limit, 15)) {
    registerValid(multiArtistBucket, true, true);
    registerValid(vibeBucket, false, true);
    registerValid(artistBucket, false, true);
    registerValid(existingPool, false, true);
  }

  const buckets = new Map<string, Track[]>();
  for (const tr of dedupedValid) {
    const key = cleanArtistKey(tr) || tr.id;
    const list = buckets.get(key) || [];
    list.push(tr);
    buckets.set(key, list);
  }

  for (const list of buckets.values()) shuffleInPlace(list);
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
  // Pass 3: When enough distinct artists exist (>=3), allow up to 3–5 tracks/artist (still no consecutive duplicates)
  if (collected.length < limit && buckets.size >= 3) {
    const maxCap = buckets.size >= 5 ? 5 : 3;
    for (let cap = 3; cap <= maxCap && collected.length < limit; cap++) {
      let progressed = true;
      while (collected.length < limit && progressed) {
        progressed = false;
        for (const key of orderedKeys) {
          if (collected.length >= limit) break;
          if (tryPickFromBucket(key, cap, false)) progressed = true;
        }
      }
    }
  }
  // Pass 4: Fallback when pool has very few artists (keeps same-artist tracks like unit test pools)
  if (buckets.size === 1) {
    while (collected.length < limit && tryPickFromBucket(orderedKeys[0], 2, true)) {
      // A sparse station should end rather than turn into an artist discography.
    }
  }

  return [seed, ...collected.slice(0, Math.max(1, limit))];
}

/**
 * Fetches a fresh, non-repeating continuation batch when an active Radio queue is running low
 * or reaches its end. Anchors from a recent style-matched tail track so YouTube/Deezer graphs
 * unlock brand-new songs instead of repeating the initial seed's neighborhood.
 */
export async function buildRadioContinuationTracks(
  originalSeed: Track,
  currentQueue: Track[],
  seenTracks: Track[],
  batchSize = 25,
  account = "guest",
): Promise<Track[]> {
  const seed = normalizeTrack(originalSeed);
  const seedFamily = classifyTrackStyleFamily(seed);
  const excludeList: Track[] = [...currentQueue, ...seenTracks, seed];
  const excludeIds = new Set(excludeList.map((t) => t.id));

  let anchor = seed;
  for (let i = currentQueue.length - 1; i >= 0; i--) {
    const cand = currentQueue[i];
    if (!cand || cand.id === seed.id || areTracksSameIdentity(cand, seed)) continue;
    if (isGenreCompatible(seed, seedFamily, cand)) {
      anchor = cand;
      break;
    }
  }

  const fresh: Track[] = [];
  const appendFresh = (items: Track[]) => {
    for (const raw of items) {
      if (!raw || !raw.id) continue;
      if (raw.id === anchor.id || raw.id === seed.id) continue;
      if (excludeIds.has(raw.id)) continue;
      if (excludeList.some((ex) => isSameRadioSong(ex, raw))) continue;
      if (fresh.some((f) => isSameRadioSong(f, raw))) continue;
      if (!isGenreCompatible(seed, seedFamily, raw)) continue;
      excludeIds.add(raw.id);
      fresh.push(raw);
      if (fresh.length >= batchSize) break;
    }
  };

  const firstBatch = await buildSongRadioQueue(
    anchor,
    [],
    Math.max(batchSize, 25),
    account,
    excludeList,
  );
  appendFresh(firstBatch);

  if (fresh.length < 10 && anchor.id !== seed.id) {
    const secondBatch = await buildSongRadioQueue(
      seed,
      [],
      batchSize,
      account,
      [...excludeList, ...fresh],
    );
    appendFresh(secondBatch);
  }

  return fresh.slice(0, batchSize);
}
