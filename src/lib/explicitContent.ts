/**
 * Smart Explicit Content Detection ([E] Badge)
 *
 * Prioritizes authoritative source metadata (`isExplicit` / `explicit`),
 * respects `(Clean)` / `(Radio Edit)` overrides, and intelligently falls back
 * to explicit title markers and English/Persian profanity patterns on title or lyrics.
 */

import type { LyricLine, Track } from "./types";

const CLEAN_OVERRIDE_REGEX = /\b(?:clean\s*(?:version|edit|mix)?|radio\s*edit|censored|edited\s*version)\b/i;
const EXPLICIT_MARKER_REGEX = /(?:\[\s*e\s*\]|\(\s*explicit(?:\s+version|\s+lyrics)?\s*\)|\[\s*explicit(?:\s+version|\s+lyrics)?\s*\]|\bexplicit\s+(?:version|lyrics|mix)\b|\bparental\s+advisory\b|\buncensored\b)/i;

const EN_PROFANITY_REGEX =
  /\b(?:fuck(?:ing|ed|er|ers|s)?|motherfuck(?:er|ers|ing|in)?|shit(?:ty|ting|s)?|bullshit|bitch(?:es|ing|y)?|nigga(?:s|z)?|nigger(?:s)?|asshole(?:s)?|pussy|pussies|cunt(?:s)?|whore(?:s)?|slut(?:s)?|dickhead(?:s)?|cocksucker(?:s)?)\b/i;

const FA_PROFANITY_REGEX =
  /(?:^|[\s،,.!?()\[\]"'«»])(?:کص(?:کش|خل|شعر|ننه|مادر|لیس)?|کس(?:کش|خل|شعر|ننه|مادر)?|کیر(?:م|ت|ش|ی|خر)?|جنده|کونی|مادرجنده|خارکص(?:ده)?|گایید(?:م|مت|ن|نش|ه)?|بگام|بگا|تخمی|حرومزاده|لاشی|پدرسگ|جاکش|دیوث)(?=$|[\s،,.!?()\[\]"'«»])/i;

export function detectTrackExplicit(
  track: Pick<Track, "title" | "titleFa" | "album" | "genre" | "isExplicit" | "explicit"> | null | undefined,
  lyrics?: LyricLine[] | string | null,
): boolean {
  if (!track) return false;

  const combinedTitle = `${track.title || ""} ${track.titleFa || ""}`.trim();
  if (CLEAN_OVERRIDE_REGEX.test(combinedTitle)) {
    return false;
  }

  if (track.isExplicit === true || track.explicit === true) {
    return true;
  }

  const meta = `${combinedTitle} ${track.album || ""} ${track.genre || ""}`;
  if (EXPLICIT_MARKER_REGEX.test(meta)) {
    return true;
  }

  if (EN_PROFANITY_REGEX.test(combinedTitle) || FA_PROFANITY_REGEX.test(combinedTitle)) {
    return true;
  }

  if (lyrics) {
    const lyricText = Array.isArray(lyrics)
      ? lyrics.map((l) => l.text || "").join("\n")
      : String(lyrics);
    if (lyricText && (EN_PROFANITY_REGEX.test(lyricText) || FA_PROFANITY_REGEX.test(lyricText))) {
      return true;
    }
  }

  return false;
}
