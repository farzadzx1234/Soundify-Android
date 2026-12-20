/**
 * Lyrics Cleaning, Query Sanitization & Cascade Verification
 *
 * Ensures lyrics lookups are accurate, preventing wrong track matches
 * (such as matching artist but showing completely different track lyrics)
 * and stripping promotional/video noise tags from queries.
 */

import { formatLrcTimestamp, parseLrc } from "./lrc";
import type { LyricLine } from "./types";

// Noise patterns commonly present in YouTube / external track titles
const NOISE_PATTERNS = [
  /\([^)]*(?:official|audio|video|music\s*video|lyric\s*video|clip|lyrics?|paroles|letra(?:s)?|testo|songtext|tekst|officiel(?:le)?|oficial|ufficiale|traduction|traducida|subtitulad[oa]|subtitled|resmi|explicit|clean|remix|hd|4k)[^)]*\)/gi,
  /\[[^\]]*(?:official|audio|video|music\s*video|lyric\s*video|clip|lyrics?|paroles|letra(?:s)?|testo|songtext|tekst|officiel(?:le)?|oficial|ufficiale|traduction|traducida|subtitulad[oa]|subtitled|resmi|explicit|clean|remix|hd|4k)[^\]]*\]/gi,
  /\b(?:official\s*(?:audio|video|music\s*video|lyric\s*video))\b/gi,
  /\b(?:music\s*video|video\s*clip|lyric\s*video)\b/gi,
  /\b(?:320|128)\s*(?:kbps)?\b/gi,
  /(?:^|\s)(?:ریمیکس|موزیک ویدیو|ویدیو رسمی|صوتی رسمی|کیفیت 320|کیفیت 128)(?:\s|$)/gu,
  /\((?:feat\.?|ft\.?)\s*[^)]+\)/gi,
  /\[(?:feat\.?|ft\.?)\s*[^\]]+\]/gi,
  /\b(?:feat\.?|ft\.?)\s+[^\s\-–—]+(?:\s+[^\s\-–—]+)?/gi,
  /\b(?:full\s*track|extended\s*mix|original\s*mix)\b/gi,
  /\s{2,}/g,
];

/**
 * Normalizes Persian characters and removes diacritics.
 */
export function normalizePersianChars(str: string): string {
  if (!str) return "";
  return str
    .replace(/[\u064B-\u065F\u0670]/g, "")
    .replace(/[\u064A\u0649]/g, "ی")
    .replace(/[\u0643]/g, "ک")
    .replace(/[\u0622\u0623\u0625]/g, "ا")
    .replace(/[ـ\-_،,.;:!?؟()[\]{}'"]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Sanitizes a title string by removing video tags, quality indicators, and collaboration markers.
 */
export function cleanTitleString(title: string): string {
  if (!title) return "";
  let cleaned = title.replace(/[\u200B-\u200D\uFEFF]/g, "");
  for (const pat of NOISE_PATTERNS) {
    cleaned = cleaned.replace(pat, " ");
  }
  return cleaned.replace(/\s+/g, " ").trim();
}

/**
 * Extracts true title and artist when title is formatted as "Artist - Song Title" or "Song Title - Artist".
 */
export function extractCleanTitleAndArtist(
  rawTitle: string,
  rawArtist?: string,
): { title: string; artist: string } {
  let title = cleanTitleString(rawTitle || "");
  let artist = (rawArtist || "").trim();

  // If artist is generic / placeholder
  let isGenericArtist =
    !artist ||
    artist.toLowerCase() === "artist" ||
    artist.toLowerCase() === "youtube" ||
    artist.toLowerCase() === "soundcloud" ||
    artist.toLowerCase() === "spotify" ||
    artist === "هنرمند" ||
    artist === "خواننده";

  // Check if title has a separator like " - " or " – " or " — "
  const dashMatch = title.split(/\s*[-–—:]\s*/);
  if (dashMatch.length >= 2) {
    const left = dashMatch[0].trim();
    const right = dashMatch.slice(1).join(" - ").trim();

    // Case 1: artist already matches left part
    if (artist && normalizePersianChars(left).toLowerCase() === normalizePersianChars(artist).toLowerCase()) {
      title = right;
    } else if (isGenericArtist && left.length > 1 && right.length > 1) {
      // e.g. "Hoossein - Be Mola" where artist was generic
      artist = left;
      title = right;
      isGenericArtist = false;
    } else if (artist && normalizePersianChars(right).toLowerCase() === normalizePersianChars(artist).toLowerCase()) {
      // e.g. "Be Mola - Hoossein"
      title = left;
    }
  }

  // Double-clean any leftover noise
  title = cleanTitleString(title);

  return {
    title: title || rawTitle,
    artist: isGenericArtist ? "" : artist,
  };
}

/**
 * Calculates word-overlap similarity to ensure candidate lyrics belong to the requested track.
 */
export function calculateTitleSimilarity(targetTitle: string, candidateTitle: string): number {
  const normTarget = normalizePersianChars(cleanTitleString(targetTitle)).toLowerCase();
  const normCandidate = normalizePersianChars(cleanTitleString(candidateTitle)).toLowerCase();

  if (normTarget === normCandidate) return 1.0;
  if (normCandidate.includes(normTarget) || normTarget.includes(normCandidate)) return 0.85;

  const targetWords = normTarget.split(" ").filter((w) => w.length > 1);
  const candidateWords = new Set(normCandidate.split(" ").filter((w) => w.length > 1));

  if (targetWords.length === 0 || candidateWords.size === 0) return 0;

  let matches = 0;
  for (const word of targetWords) {
    if (candidateWords.has(word)) {
      matches++;
    }
  }

  return matches / targetWords.length;
}

export interface DirectLyricsResult {
  found: boolean;
  source: string;
  lrcContent: string;
  lines: LyricLine[];
  providerTrackName?: string;
  providerArtistName?: string;
}

export function convertPlainLyricsToLines(
  plain: string,
  durationSec?: number,
): { lrcContent: string; lines: LyricLine[] } {
  const rawLines = plain.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);
  if (rawLines.length === 0) return { lrcContent: "", lines: [] };
  const stepMs = typeof durationSec === "number" && durationSec > 10
    ? Math.round((durationSec * 1000) / (rawLines.length + 1))
    : 4000;
  const lines: LyricLine[] = rawLines.map((text, i) => ({
    timeMs: i * stepMs,
    text,
  }));
  const lrcContent = lines.map((l) => `${formatLrcTimestamp(l.timeMs)} ${l.text}`).join("\n");
  return { lrcContent, lines };
}

/**
 * Direct client-side LRCLIB fetcher with strict title verification.
 * Serves as resilient fallback when backend endpoint is unreachable or misses.
 */
const FOREIGN_SCRIPT_DETECT_RE =
  /[\u0900-\u09FF\u0B00-\u0BFF\u0C00-\u0C7F\u0E00-\u0E7F\u0400-\u04FF\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/;
const FOREIGN_SCRIPT_RE =
  /[\u0900-\u09FF\u0B00-\u0BFF\u0C00-\u0C7F\u0E00-\u0E7F\u0400-\u04FF\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/g;

function normalizeLyricMatchTokens(raw: string): string {
  return (raw || "")
    .toLowerCase()
    .replace(/\u200c/g, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const GENERIC_ARTIST_TOKENS_CLIENT = new Set([
  "the", "and", "feat", "ft", "with", "music", "official", "records", "record",
  "entertainment", "media", "studio", "studios", "channel", "vevo", "topic",
  "production", "productions", "audio", "video", "lyrics", "lyric", "live",
  "remix", "radio", "club", "band", "sound", "sounds", "persian", "rap", "hiphop",
  "tv", "hd", "hq", "pm", "avang", "javan", "bia2", "nex1", "taraneh", "moltafet",
  "label", "distribution", "network", "presents", "original",
]);

/**
 * Detects Soundify's generic bundled placeholder lines so they are never treated
 * as real song lyrics, never persisted over real offline lyrics, and never block auto-fetch.
 */
export function isPlaceholderLyrics(
  lyrics?: { lines?: Array<{ text?: string; timeMs?: number } | null>; source?: string; lrcContent?: string } | null,
): boolean {
  if (!lyrics) return false;
  const lines = Array.isArray(lyrics.lines) ? lyrics.lines : [];
  if (lines.length === 0) return false;
  const joined = lines
    .map((l) => (l?.text || "").trim().toLowerCase())
    .filter(Boolean)
    .join(" ");
  if (!joined) return true;
  if (
    joined.includes("soundify live lyrics") ||
    joined.includes("موسیقی در حال پخش است")
  ) {
    return true;
  }
  if (lines.length <= 3 && /^[\s♫♪♬♩.…·-]+$/u.test(joined)) {
    return true;
  }
  return false;
}

function isLyricsArtistMatchClient(targetArtist?: string, candArtist?: string): boolean {
  const nt = normalizeLyricMatchTokens(targetArtist || "");
  if (!nt) return true;
  const nc = normalizeLyricMatchTokens(candArtist || "");
  if (!nc) return false;
  if (nt === nc) return true;
  const tToks = new Set(nt.split(" ").filter((t) => t.length >= 2 && !GENERIC_ARTIST_TOKENS_CLIENT.has(t)));
  const cToks = new Set(nc.split(" ").filter((t) => t.length >= 2 && !GENERIC_ARTIST_TOKENS_CLIENT.has(t)));
  if (tToks.size === 0 || cToks.size === 0) return false;
  for (const t of tToks) {
    if (t.length >= 4 && cToks.has(t)) return true;
  }
  let matched = 0;
  tToks.forEach((t) => {
    if (cToks.has(t)) matched++;
  });
  if (tToks.size === 1) return matched === 1;
  return matched >= Math.min(2, tToks.size) || (matched === 1 && cToks.size === 1);
}

function isLyricsDurationMatchClient(targetSec?: number, candSec?: number): boolean {
  if (!targetSec || targetSec <= 20 || !candSec || candSec <= 20) return true;
  return Math.abs(targetSec - candSec) <= 22;
}

function isLyricsScriptCompatibleClient(title: string, artist: string | undefined, text: string): boolean {
  if (!text) return true;
  const meta = `${title || ""} ${artist || ""}`;
  if (FOREIGN_SCRIPT_DETECT_RE.test(meta)) return true;
  const matches = text.slice(0, 800).match(FOREIGN_SCRIPT_RE);
  return !matches || matches.length < 4;
}

export async function fetchLrclibDirectly(
  title: string,
  artist?: string,
  durationSec?: number,
): Promise<DirectLyricsResult> {
  const { title: cleanTitle, artist: cleanArtist } = extractCleanTitleAndArtist(title, artist);

  // Rule: NEVER search without title
  if (!cleanTitle || cleanTitle.length < 2) {
    return { found: false, source: "none", lrcContent: "", lines: [] };
  }

  // 1. Try exact get if artist is present
  if (cleanArtist) {
    try {
      const sp = new URLSearchParams({
        track_name: cleanTitle,
        artist_name: cleanArtist,
      });
      if (typeof durationSec === "number" && durationSec > 0) {
        sp.set("duration", String(Math.round(durationSec)));
      }
      const res = await fetch(`https://lrclib.net/api/get?${sp.toString()}`, {
        headers: {
          "L-User-Agent": "Soundify-Android/1.0 (+https://github.com/farzadzx1234/Soundify-Android)",
        },
      });
      if (res.ok) {
        const data = (await res.json()) as {
          syncedLyrics?: string;
          plainLyrics?: string;
          trackName?: string;
          artistName?: string;
          duration?: number;
        };
        const metaOk =
          isLyricsArtistMatchClient(cleanArtist, data.artistName) &&
          isLyricsDurationMatchClient(durationSec, data.duration) &&
          (!data.trackName || calculateTitleSimilarity(cleanTitle, data.trackName) >= 0.5);
        const lrc = data.syncedLyrics || "";
        if (metaOk && lrc && lrc.trim().length > 0 && isLyricsScriptCompatibleClient(cleanTitle, cleanArtist, lrc)) {
          const lines = parseLrc(lrc);
          if (lines.length > 0) {
            return {
              found: true,
              source: "lrclib-direct",
              lrcContent: lrc,
              lines,
              providerTrackName: data.trackName,
              providerArtistName: data.artistName,
            };
          }
        }
        // Fallback to plain lyrics if synced is absent
        if (
          metaOk &&
          data.plainLyrics &&
          data.plainLyrics.trim().length > 0 &&
          isLyricsScriptCompatibleClient(cleanTitle, cleanArtist, data.plainLyrics)
        ) {
          const { lrcContent: plainLrc, lines: plainLines } = convertPlainLyricsToLines(data.plainLyrics, durationSec);
          if (plainLines.length > 0) {
            return {
              found: true,
              source: "lrclib-plain",
              lrcContent: plainLrc,
              lines: plainLines,
              providerTrackName: data.trackName,
              providerArtistName: data.artistName,
            };
          }
        }
      }
    } catch {
      // fall through to search
    }
  }

  // 2. Fallback: Search with query string
  try {
    const q = `${cleanArtist ? `${cleanArtist} ` : ""}${cleanTitle}`.trim();
    const res = await fetch(`https://lrclib.net/api/search?q=${encodeURIComponent(q)}`, {
      headers: {
        "L-User-Agent": "Soundify-Android/1.0 (+https://github.com/farzadzx1234/Soundify-Android)",
      },
    });

    if (res.ok) {
      const list = (await res.json()) as Array<{
        trackName?: string;
        artistName?: string;
        syncedLyrics?: string;
        plainLyrics?: string;
        duration?: number;
      }>;

      if (Array.isArray(list) && list.length > 0) {
        let bestSynced: { item: (typeof list)[number]; score: number; lines: ReturnType<typeof parseLrc> } | null = null;
        let bestPlain: { item: (typeof list)[number]; score: number } | null = null;
        for (const item of list) {
          if (!item.trackName) continue;
          const similarity = calculateTitleSimilarity(cleanTitle, item.trackName);
          if (similarity < 0.48) continue;
          if (!isLyricsArtistMatchClient(cleanArtist, item.artistName)) continue;
          if (!isLyricsDurationMatchClient(durationSec, item.duration)) continue;
          const durPenalty =
            durationSec && durationSec > 20 && item.duration && item.duration > 20
              ? Math.abs(durationSec - item.duration) * 0.8
              : 4;
          const score = similarity * 50 - durPenalty;
          if (item.syncedLyrics && isLyricsScriptCompatibleClient(cleanTitle, cleanArtist, item.syncedLyrics)) {
            const lines = parseLrc(item.syncedLyrics);
            if (lines.length > 0 && (!bestSynced || score > bestSynced.score)) {
              bestSynced = { item, score, lines };
            }
            continue;
          }
          if (
            item.plainLyrics &&
            similarity >= 0.58 &&
            isLyricsScriptCompatibleClient(cleanTitle, cleanArtist, item.plainLyrics) &&
            (!bestPlain || score > bestPlain.score)
          ) {
            bestPlain = { item, score };
          }
        }
        if (bestSynced?.item.syncedLyrics) {
          return {
            found: true,
            source: "lrclib-direct",
            lrcContent: bestSynced.item.syncedLyrics,
            lines: bestSynced.lines,
            providerTrackName: bestSynced.item.trackName,
            providerArtistName: bestSynced.item.artistName,
          };
        }
        if (bestPlain?.item.plainLyrics) {
          const { lrcContent: plainLrc, lines: plainLines } = convertPlainLyricsToLines(
            bestPlain.item.plainLyrics,
            durationSec,
          );
          if (plainLines.length > 0) {
            return {
              found: true,
              source: "lrclib-plain",
              lrcContent: plainLrc,
              lines: plainLines,
              providerTrackName: bestPlain.item.trackName,
              providerArtistName: bestPlain.item.artistName,
            };
          }
        }
      }
    }
  } catch {}

  return { found: false, source: "none", lrcContent: "", lines: [] };
}

interface LyricsDirectNativePlugin {
  fetchLyrics?: (options: {
    title: string;
    artist: string;
    durationSec?: number;
    videoId?: string;
    forceRefresh?: boolean;
  }) => Promise<{
    ok?: boolean;
    found?: boolean;
    source?: string;
    isSynced?: boolean;
    lrcContent?: string;
    plainLyrics?: string;
    providerTrackName?: string;
    providerArtistName?: string;
  }>;
  searchAllSources?: (options: {
    title: string;
    artist: string;
    durationSec?: number;
    videoId?: string;
    preferredSource?: string;
  }) => Promise<{
    ok?: boolean;
    sources?: Array<{
      source?: string;
      name?: string;
      isSynced?: boolean;
      lineCount?: number;
      lrcContent?: string;
      plainLyrics?: string;
      providerTrackName?: string;
      providerArtistName?: string;
    }>;
  }>;
  translateLyrics?: (options: {
    lines: string[];
    targetLang: "fa" | "en";
    title?: string;
    artist?: string;
  }) => Promise<{
    ok?: boolean;
    translatedLines?: string[];
    targetLang?: "fa" | "en";
    provider?: string;
    error?: string;
  }>;
}

function getLyricsDirectNativePlugin(): LyricsDirectNativePlugin | null {
  if (typeof window === "undefined") return null;
  const plugins = (window as unknown as { Capacitor?: { Plugins?: Record<string, unknown> } })
    .Capacitor?.Plugins;
  return (plugins?.LyricsDirect as LyricsDirectNativePlugin) || null;
}

export async function translateLyricsDirectly(
  lines: string[],
  targetLang: "fa" | "en",
  meta?: { title?: string; artist?: string },
): Promise<{ translatedLines: string[]; targetLang: "fa" | "en"; provider: string } | null> {
  if (!Array.isArray(lines) || lines.length === 0) return null;
  const nativePlugin = getLyricsDirectNativePlugin();
  if (!nativePlugin?.translateLyrics) return null;

  try {
    const res = await nativePlugin.translateLyrics({
      lines,
      targetLang,
      title: meta?.title,
      artist: meta?.artist,
    });
    if (res?.ok && Array.isArray(res.translatedLines) && res.translatedLines.length === lines.length) {
      const hasAny = res.translatedLines.some((s) => typeof s === "string" && s.trim().length > 0);
      if (hasAny) {
        return {
          translatedLines: res.translatedLines.map((s) => (typeof s === "string" ? s : "")),
          targetLang: res.targetLang === "en" ? "en" : "fa",
          provider: res.provider || "google-direct",
        };
      }
    }
  } catch {
    // Fall back cleanly to backend translation API
  }
  return null;
}

/**
 * Multi-source lyrics cascade:
 * On Android native, invokes the 7-source parallel `LyricsDirectPlugin`
 * (LRCLIB, LyricsPlus, BetterLyrics, KuGou, NetEase 163, YouTube Music, YouTube Captions),
 * then falls back to direct LRCLIB fetch on web or when native misses.
 */
export async function fetchMultiSourceLyricsDirectly(
  title: string,
  artist?: string,
  durationSec?: number,
  videoId?: string,
  forceRefresh?: boolean,
): Promise<DirectLyricsResult> {
  const { title: cleanTitle, artist: cleanArtist } = extractCleanTitleAndArtist(title, artist);
  if (!cleanTitle || cleanTitle.length < 2) {
    return { found: false, source: "none", lrcContent: "", lines: [] };
  }

  const nativePlugin = getLyricsDirectNativePlugin();
  if (nativePlugin?.fetchLyrics) {
    try {
      const res = await nativePlugin.fetchLyrics({
        title: cleanTitle,
        artist: cleanArtist || "",
        durationSec: typeof durationSec === "number" && durationSec > 0 ? Math.round(durationSec) : 0,
        videoId: videoId || "",
        forceRefresh: Boolean(forceRefresh),
      });
      if (res?.ok && res?.found) {
        if (res.lrcContent && res.lrcContent.trim().length > 0) {
          const lines = parseLrc(res.lrcContent);
          if (lines.length > 0) {
            return {
              found: true,
              source: res.source || "lyrics-direct",
              lrcContent: res.lrcContent,
              lines,
              providerTrackName: res.providerTrackName,
              providerArtistName: res.providerArtistName,
            };
          }
        }
        if (res.plainLyrics && res.plainLyrics.trim().length > 0) {
          const { lrcContent: plainLrc, lines: plainLines } = convertPlainLyricsToLines(res.plainLyrics, durationSec);
          if (plainLines.length > 0) {
            return {
              found: true,
              source: res.source || "lyrics-plain",
              lrcContent: plainLrc,
              lines: plainLines,
              providerTrackName: res.providerTrackName,
              providerArtistName: res.providerArtistName,
            };
          }
        }
      }
      if (res?.ok && res?.found === false) {
        // Native 11-source engine already ran strict LRCLIB/LRC.RED/etc. checks; do not override with a lax fallback.
        return { found: false, source: "none", lrcContent: "", lines: [] };
      }
    } catch {
      // fall through to direct LRCLIB
    }
  }

  return fetchLrclibDirectly(cleanTitle, cleanArtist, durationSec);
}

export interface DirectLyricsSourceCandidate {
  source: string;
  name: string;
  isSynced: boolean;
  lineCount: number;
  lrcContent: string;
  providerTrackName?: string;
  providerArtistName?: string;
}

/**
 * Interactive multi-source lyrics search across all 7 native providers
 * (LRCLIB, LyricsPlus, BetterLyrics, KuGou, NetEase 163, YouTube Music, YouTube Captions)
 * plus LRCLIB direct multi-match search fallback on web.
 */
export async function searchAllLyricsSourcesDirectly(options: {
  title: string;
  artist?: string;
  durationSec?: number;
  videoId?: string;
  preferredSource?: string;
}): Promise<DirectLyricsSourceCandidate[]> {
  const { title: cleanTitle, artist: cleanArtist } = extractCleanTitleAndArtist(
    options.title,
    options.artist,
  );
  if (!cleanTitle || cleanTitle.length < 2) return [];

  const preferred = (options.preferredSource || "all").trim().toLowerCase();
  const candidates: DirectLyricsSourceCandidate[] = [];
  const seenKeys = new Set<string>();

  const pushUnique = (cand: DirectLyricsSourceCandidate) => {
    if (!cand.lrcContent.trim() || cand.lineCount <= 0) return;
    const key = `${cand.source}::${cand.lineCount}::${cand.lrcContent.slice(0, 48)}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    candidates.push(cand);
  };

  const nativePlugin = getLyricsDirectNativePlugin();
  if (nativePlugin?.searchAllSources) {
    try {
      const res = await nativePlugin.searchAllSources({
        title: cleanTitle,
        artist: cleanArtist || "",
        durationSec:
          typeof options.durationSec === "number" && options.durationSec > 0
            ? Math.round(options.durationSec)
            : 0,
        videoId: options.videoId || "",
        preferredSource: preferred,
      });
      if (res?.ok && Array.isArray(res.sources)) {
        for (const item of res.sources) {
          const src = (item.source || "lyrics-direct").trim();
          const name = (item.name || src).trim();
          if (item.lrcContent && item.lrcContent.trim()) {
            const parsed = parseLrc(item.lrcContent);
            if (parsed.length > 0) {
              pushUnique({
                source: src,
                name,
                isSynced: Boolean(item.isSynced),
                lineCount: parsed.length,
                lrcContent: item.lrcContent.trim(),
                providerTrackName: item.providerTrackName,
                providerArtistName: item.providerArtistName,
              });
              continue;
            }
          }
          if (item.plainLyrics && item.plainLyrics.trim()) {
            const { lrcContent: plainLrc, lines } = convertPlainLyricsToLines(
              item.plainLyrics,
              options.durationSec,
            );
            if (lines.length > 0) {
              pushUnique({
                source: src,
                name,
                isSynced: false,
                lineCount: lines.length,
                lrcContent: plainLrc,
                providerTrackName: item.providerTrackName,
                providerArtistName: item.providerArtistName,
              });
            }
          }
        }
      }
    } catch {}
  }

  // On web or if searching LRCLIB specifically, also collect top LRCLIB multi-matches
  if ((preferred === "all" || preferred === "lrclib") && (!nativePlugin?.searchAllSources || candidates.length === 0)) {
    try {
      const q = cleanArtist ? `${cleanArtist} ${cleanTitle}` : cleanTitle;
      const res = await fetch(`https://lrclib.net/api/search?q=${encodeURIComponent(q)}`, {
        signal: AbortSignal.timeout(4500),
      });
      if (res.ok) {
        const list = (await res.json()) as Array<{
          trackName?: string;
          artistName?: string;
          duration?: number;
          syncedLyrics?: string;
          plainLyrics?: string;
        }>;
        if (Array.isArray(list)) {
          for (const entry of list.slice(0, 6)) {
            if (!entry?.trackName) continue;
            if (calculateTitleSimilarity(cleanTitle, entry.trackName) < 0.35) continue;
            if (entry.syncedLyrics && entry.syncedLyrics.trim()) {
              const parsed = parseLrc(entry.syncedLyrics);
              if (parsed.length > 0) {
                pushUnique({
                  source: "lrclib",
                  name: "LRCLIB",
                  isSynced: true,
                  lineCount: parsed.length,
                  lrcContent: entry.syncedLyrics.trim(),
                  providerTrackName: entry.trackName,
                  providerArtistName: entry.artistName,
                });
                continue;
              }
            }
            if (entry.plainLyrics && entry.plainLyrics.trim()) {
              const { lrcContent: plainLrc, lines } = convertPlainLyricsToLines(
                entry.plainLyrics,
                entry.duration || options.durationSec,
              );
              if (lines.length > 0) {
                pushUnique({
                  source: "lrclib-plain",
                  name: "LRCLIB (متن ساده)",
                  isSynced: false,
                  lineCount: lines.length,
                  lrcContent: plainLrc,
                  providerTrackName: entry.trackName,
                  providerArtistName: entry.artistName,
                });
              }
            }
          }
        }
      }
    } catch {}
  }

  return candidates;
}
