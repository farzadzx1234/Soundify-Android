"use client";

import { inferArtistStyleFamily, type ArtistStyleFamily } from "./artistResolver";
import type { Track } from "./types";

export type TrackLanguageFamily =
  | "persian"
  | "turkish"
  | "arabic"
  | "english_latin"
  | "cyrillic"
  | "cjk"
  | "south_asian"
  | "unknown";

export type TrackSubGenre =
  | "phonk"
  | "drill"
  | "trap"
  | "lofi"
  | "deep_house"
  | "metal"
  | "alternative"
  | "classic_rock"
  | "nostalgia"
  | "remix"
  | "acoustic"
  | "general";

export interface SmartStyleClassification {
  family: ArtistStyleFamily;
  language: TrackLanguageFamily;
  subGenre: TrackSubGenre;
  confidence: number; // 0..1
  isNonMusicNoise: boolean;
  reasons: string[];
}

const GENERIC_GENRE_RE =
  /^(?:local|other|unknown|music|general|youtube|youtube stream|soundcloud|soundcloud stream|spotify|apple|deezer|web|audio|song)$/i;

const PERSIAN_SCRIPT_RE = /[\u0600-\u06FF]/;
const PERSIAN_SPECIFIC_RE = /[پچژگکیکی]/;
const ARABIC_DIACRITICS_OR_LETTERS_RE = /[ًٌٍَُِّْة]/;
const TURKISH_SCRIPT_RE = /[ğĞşŞıİ]/;
const TURKISH_HINT_RE =
  /\b(?:türkçe|turkish|şarkı|aşk|gözler|hayat|seviyorum|kalp|gece|yalnız|seni|beni|daha|nasıl|değil)\b/i;
const CYRILLIC_RE = /[\u0400-\u04FF]/;
const CJK_RE = /[\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/;
const SOUTH_ASIAN_RE = /[\u0900-\u097F\u0980-\u09FF\u0A00-\u0A7F\u0B80-\u0BFF]/;

// High-precision Finglish (romanized Persian) lexical markers so Latin-titled Persian tracks
// stay inside Persian stations instead of drifting into foreign Pop/Rap radio.
const FINGLISH_MARKERS_RE =
  /\b(?:eshgh|eshgham|delam|deltangi|delbar|shab|shabgard|ashegh|asheghane|gham|ghamgin|khoda|khodahafez|khodet|bego|raft|rafti|dard|faghat|baran|chashm|cheshm|cheshat|zendegi|didam|migan|nadaram|mikham|mikhom|bia|boro|hame|ghesseh|ghese|roya|divoone|divooneh|baham|tanha|tanhayi|sard|garm|dast|dastat|nafas|yadam|yadet|tooro|manam|bahat|bedoon|behet|azizam|khatere|khatereh|boghz|ashk|gisu|parvaz|donya|donyam|ashegi|sookoot|sokoot|shogh|harf|harfam|halam|halet|farda|emshab|dirooz|behtarin|khab|bigharar|saye|paeez|bahar|tabestan|zemestan|baroon|tehran|iran|shiraz|karaj|isfahan|mashhad)\b/i;

const NON_MUSIC_NOISE_RE =
  /\b(?:podcast|interview|مصاحبه|پادکست|reaction|واکنش|tutorial|آموزش|vlog|ولاگ|news|اخبار|comedy|کمدی|stand[\s-]?up|استندآپ|prank|دوربین مخفی|gameplay|walkthrough|trailer|تریلر|review|بررسی|unboxing|audiobook|کتاب صوتی|speech|سخنرانی|lecture|debate|مناظره|news\s*live|full\s*album|آلبوم کامل|\d+\s*hours?\b|1\s*hour|2\s*hour|3\s*hour|non[\s-]?stop\s*mix|megamix|dj\s*set|workout\s*mix|study\s*mix|sleep\s*music|white\s*noise|rain\s*sounds|asmr|karaoke\s*version|instrumental\s*only|8d\s*audio|bass\s*boosted\s*mix|nightcore|sped\s*up\s*tiktok\s*compilation)\b/i;

const ARABIC_MARKERS_RE =
  /\b(?:habibi|ya\s+habibi|arabic|khaleeji|dabke|shaabi|mahraganat|عربي|عربی|مصری|حبیبی|يا\s+ليلي|أغنية|اغنية)\b/i;

const SUBGENRE_RULES: Array<{ subGenre: TrackSubGenre; re: RegExp; familyHint?: ArtistStyleFamily }> = [
  { subGenre: "phonk", re: /\b(?:phonk|drift\s*phonk|brazilian\s*funk|funk\s*automotivo|montagem|krushclub|فونک)\b/i, familyHint: "electronic" },
  { subGenre: "drill", re: /\b(?:drill|uk\s*drill|ny\s*drill|دریل)\b/i },
  { subGenre: "trap", re: /\b(?:trap|ترپ)\b/i },
  { subGenre: "lofi", re: /\b(?:lo[\s-]?fi|lofi|chillhop|study\s*beats|لوفای)\b/i, familyHint: "electronic" },
  { subGenre: "deep_house", re: /\b(?:deep\s*house|tech\s*house|slap\s*house|melodic\s*techno|house\s*music|دیپ هاوس)\b/i, familyHint: "electronic" },
  { subGenre: "metal", re: /\b(?:heavy\s*metal|death\s*metal|thrash|metalcore|nu[\s-]?metal|متال)\b/i, familyHint: "rock" },
  { subGenre: "alternative", re: /\b(?:alternative|grunge|indie\s*rock|post[\s-]?punk|shoegaze)\b/i, familyHint: "rock" },
  { subGenre: "classic_rock", re: /\b(?:classic\s*rock|soft\s*rock|hard\s*rock|70s\s*rock|80s\s*rock)\b/i, familyHint: "rock" },
  { subGenre: "acoustic", re: /\b(?:acoustic|unplugged|آکوستیک)\b/i, familyHint: "acoustic" },
  { subGenre: "remix", re: /\b(?:remix|club\s*mix|vip\s*mix|bootleg|ریمیکس)\b/i },
];

export function isNonMusicNoiseTrack(track: Partial<Track>): boolean {
  const combined = `${track.title || ""} ${track.titleFa || ""} ${track.album || ""}`;
  return NON_MUSIC_NOISE_RE.test(combined);
}

export function detectTrackLanguage(
  track: Partial<Track>,
  hintFamily?: ArtistStyleFamily,
): TrackLanguageFamily {
  if (
    hintFamily === "persian-rap" ||
    hintFamily === "persian-pop" ||
    hintFamily === "persian-traditional"
  ) {
    return "persian";
  }
  if (hintFamily === "turkish-pop") return "turkish";

  const text = `${track.title || ""} ${track.titleFa || ""} ${track.artistName || ""} ${track.artistNameFa || ""}`;
  const meta = `${track.genre || ""} ${track.album || ""} ${text}`;

  if (TURKISH_SCRIPT_RE.test(text) || TURKISH_HINT_RE.test(meta)) return "turkish";
  if (CYRILLIC_RE.test(text)) return "cyrillic";
  if (CJK_RE.test(text)) return "cjk";
  if (SOUTH_ASIAN_RE.test(text)) return "south_asian";

  if (PERSIAN_SCRIPT_RE.test(text)) {
    if (ARABIC_MARKERS_RE.test(meta) && !PERSIAN_SPECIFIC_RE.test(text)) return "arabic";
    if (ARABIC_DIACRITICS_OR_LETTERS_RE.test(text) && !PERSIAN_SPECIFIC_RE.test(text)) return "arabic";
    return "persian";
  }

  if (/\b(?:persian|farsi|iran|iranian|فارسی|ایرانی|rap\s*farsi|persian\s*rap|persian\s*pop)\b/i.test(meta)) {
    return "persian";
  }
  if (ARABIC_MARKERS_RE.test(meta)) return "arabic";
  if (FINGLISH_MARKERS_RE.test(`${track.title || ""} ${track.album || ""}`)) return "persian";

  if (/[a-zA-Z]/.test(text)) return "english_latin";
  return "unknown";
}

export function detectTrackSubGenre(track: Partial<Track>): TrackSubGenre {
  const combined = `${track.genre || ""} ${track.mood || ""} ${track.title || ""} ${track.album || ""}`;
  for (const rule of SUBGENRE_RULES) {
    if (rule.re.test(combined)) return rule.subGenre;
  }
  return "general";
}

/**
 * Deterministic multi-signal genre, language, and sub-genre classifier.
 * Prioritizes verified artist taxonomy, explicit non-generic genre tags,
 * script/Finglish language signatures, and sub-genre lexical cues.
 */
export function classifyTrackStyleSmart(track: Partial<Track>): SmartStyleClassification {
  const reasons: string[] = [];
  const g = (track.genre || "").toLowerCase().trim();
  const m = (track.mood || "").toLowerCase().trim();
  const meta = `${g} ${m} ${(track.album || "").toLowerCase()} ${(track.title || "").toLowerCase()}`;
  const isNonMusicNoise = isNonMusicNoiseTrack(track);

  const inferredArtistFamily = inferArtistStyleFamily(track.artistName || "", track.title);
  const subGenre = detectTrackSubGenre(track);
  const language = detectTrackLanguage(track, inferredArtistFamily);
  const isPersian = language === "persian";

  if (inferredArtistFamily !== "unknown") {
    reasons.push("artist-dict");
    if (!GENERIC_GENRE_RE.test(g)) {
      if (/(?:heavy\s*metal|metal|punk|grunge|alternative|indie\s*rock|راک|متال)/i.test(g) && inferredArtistFamily !== "rock") {
        return { family: "rock", language, subGenre, confidence: 0.9, isNonMusicNoise, reasons: [...reasons, "genre-override-rock"] };
      }
      if (/(?:traditional|sonati|classical|dastgah|سنتی|کلاسیک|دستگاه|موسیقی اصیل)/i.test(g) && inferredArtistFamily !== "persian-traditional" && inferredArtistFamily !== "classical") {
        return { family: isPersian ? "persian-traditional" : "classical", language, subGenre, confidence: 0.9, isNonMusicNoise, reasons: [...reasons, "genre-override-trad"] };
      }
      if (/(?:edm|electronic|house|techno|trance|dubstep|synth|phonk|الکترونیک|هاوس|تکنو|فونک)/i.test(g) && inferredArtistFamily !== "electronic") {
        return { family: "electronic", language, subGenre, confidence: 0.88, isNonMusicNoise, reasons: [...reasons, "genre-override-edm"] };
      }
      if (/(?:jazz|blues|جز)/i.test(g) && inferredArtistFamily !== "rnb") {
        return { family: "rnb", language, subGenre, confidence: 0.88, isNonMusicNoise, reasons: [...reasons, "genre-override-jazz"] };
      }
    }
    return { family: inferredArtistFamily, language, subGenre, confidence: 0.95, isNonMusicNoise, reasons };
  }

  // Phonk / Brazilian funk / drift / lofi / deep house lexical classification
  if (subGenre === "phonk" || subGenre === "lofi" || subGenre === "deep_house") {
    return { family: "electronic", language, subGenre, confidence: 0.84, isNonMusicNoise, reasons: [`subgenre:${subGenre}`] };
  }
  if (subGenre === "metal" || subGenre === "classic_rock" || subGenre === "alternative") {
    return { family: "rock", language, subGenre, confidence: 0.82, isNonMusicNoise, reasons: [`subgenre:${subGenre}`] };
  }

  if (!GENERIC_GENRE_RE.test(g)) {
    if (/(?:rap|hip[\s/-]?hop|trap|drill|grime|رپ|هیپ\s*هاپ|ترپ|دریل)/i.test(g) || /(?:persian rap|rap\s*farsi|french rap|رپ فارسی)/i.test(meta)) {
      return { family: isPersian ? "persian-rap" : "hiphop", language, subGenre, confidence: 0.86, isNonMusicNoise, reasons: ["genre-tag-rap"] };
    }
    if (/(?:traditional|sonati|classical|dastgah|سنتی|کلاسیک|دستگاه|موسیقی اصیل)/i.test(g)) {
      return { family: isPersian ? "persian-traditional" : "classical", language, subGenre, confidence: 0.86, isNonMusicNoise, reasons: ["genre-tag-trad"] };
    }
    if (/(?:rock|metal|punk|grunge|alternative|indie rock|راک|متال)/i.test(g)) {
      return { family: "rock", language, subGenre, confidence: 0.84, isNonMusicNoise, reasons: ["genre-tag-rock"] };
    }
    if (/(?:edm|electronic|house|techno|trance|dubstep|synth|phonk|الکترونیک|هاوس|تکنو|فونک)/i.test(g)) {
      return { family: "electronic", language, subGenre, confidence: 0.84, isNonMusicNoise, reasons: ["genre-tag-edm"] };
    }
    if (/(?:r&b|rnb|soul|funk|jazz|blues|سول|جز)/i.test(g)) {
      return { family: "rnb", language, subGenre, confidence: 0.82, isNonMusicNoise, reasons: ["genre-tag-rnb"] };
    }
    if (/(?:acoustic|folk|country|ballad|آکوستیک|فولک)/i.test(g)) {
      return { family: "acoustic", language, subGenre, confidence: 0.8, isNonMusicNoise, reasons: ["genre-tag-acoustic"] };
    }
    if (/(?:turkish|türkçe|ترکی)/i.test(g)) {
      return { family: "turkish-pop", language: "turkish", subGenre, confidence: 0.88, isNonMusicNoise, reasons: ["genre-tag-tr"] };
    }
    if (/(?:persian pop|pop|dance|پاپ)/i.test(g)) {
      return { family: isPersian ? "persian-pop" : "pop", language, subGenre, confidence: 0.82, isNonMusicNoise, reasons: ["genre-tag-pop"] };
    }
  }

  if (/(?:persian rap|rap\s*farsi|رپ فارسی)/i.test(meta) || (isPersian && (subGenre === "drill" || subGenre === "trap"))) {
    return { family: "persian-rap", language: "persian", subGenre, confidence: 0.78, isNonMusicNoise, reasons: ["title-rap-fa"] };
  }
  if (!isPersian && (subGenre === "drill" || subGenre === "trap")) {
    return { family: "hiphop", language, subGenre, confidence: 0.74, isNonMusicNoise, reasons: ["title-trap-drill"] };
  }
  if (isPersian && /(?:pop|sad|romantic|love|عاشقانه|شاد|غمگین|پاپ)/i.test(meta)) {
    return { family: "persian-pop", language: "persian", subGenre, confidence: 0.7, isNonMusicNoise, reasons: ["title-pop-fa"] };
  }
  if (isPersian && /(?:سنتی|دستگاه|آواز اصیل|تار|سه‌تار|سنتور)/i.test(meta)) {
    return { family: "persian-traditional", language: "persian", subGenre, confidence: 0.76, isNonMusicNoise, reasons: ["title-trad-fa"] };
  }
  if (language === "turkish") {
    return { family: "turkish-pop", language: "turkish", subGenre, confidence: 0.72, isNonMusicNoise, reasons: ["lang-turkish"] };
  }

  return { family: "unknown", language, subGenre, confidence: 0.15, isNonMusicNoise, reasons: ["unclassified"] };
}

/**
 * Checks whether a candidate track's language bucket is compatible with the seed track's language bucket.
 * Prevents foreign/Arabic/Turkish/Hindi/Russian autoplay tracks from leaking into Persian or English radio.
 */
export function areLanguagesCompatible(
  seedLang: TrackLanguageFamily,
  candLang: TrackLanguageFamily,
  seedFamily: ArtistStyleFamily,
  candFamily: ArtistStyleFamily,
  fromNativeRadioGraph = false,
): boolean {
  if (seedLang === "unknown" || candLang === "unknown") return true;
  if (seedLang === candLang) return true;
  // Many Persian rap/pop artists release tracks with Latin/English titles & stage names
  // (e.g. "HesamTiem", "Shayea", "Arta"). Allow unclassified Latin-script tracks coming directly
  // from the verified native radio graph, while still blocking known foreign-genre artists and
  // Turkish/Arabic/Cyrillic/CJK/South-Asian scripts.
  if (
    fromNativeRadioGraph &&
    seedLang === "persian" &&
    candLang === "english_latin" &&
    candFamily === "unknown"
  ) {
    return true;
  }
  // Instrumental electronic/classical/phonk can cross Latin/Cyrillic/etc. cleanly
  if (
    seedFamily === "electronic" &&
    candFamily === "electronic" &&
    (seedLang === "english_latin" || candLang === "english_latin" || seedLang === "cyrillic" || candLang === "cyrillic")
  ) {
    return true;
  }
  if (seedFamily === "classical" && candFamily === "classical") return true;
  // Strictly isolate Persian, Turkish, Arabic, CJK, and South Asian stations
  return false;
}

/**
 * Weighted neighborhood consensus vote across verified graph neighbors (excluding seed artist tracks).
 */
export function inferStyleFamilyFromNeighbors(
  neighbors: Track[],
  isSameArtist: (cand: Track) => boolean,
): ArtistStyleFamily {
  const weights = new Map<ArtistStyleFamily, number>();
  let totalWeight = 0;

  for (const raw of neighbors) {
    if (!raw || isNonMusicNoiseTrack(raw)) continue;
    if (isSameArtist(raw)) continue;
    const cls = classifyTrackStyleSmart(raw);
    if (cls.family === "unknown" || cls.confidence < 0.7) continue;
    weights.set(cls.family, (weights.get(cls.family) || 0) + cls.confidence);
    totalWeight += cls.confidence;
  }

  let bestFam: ArtistStyleFamily = "unknown";
  let bestW = 0;
  for (const [fam, w] of weights.entries()) {
    if (w > bestW) {
      bestFam = fam;
      bestW = w;
    }
  }

  if (bestFam !== "unknown" && totalWeight > 0 && bestW / totalWeight >= 0.48 && bestW >= 1.4) {
    return bestFam;
  }
  return "unknown";
}
